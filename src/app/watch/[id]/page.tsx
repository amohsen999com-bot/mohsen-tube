"use client";

import React, { use, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { VideoDetailResponse, VideoItem } from "@/lib/types";
import {
  formatDuration,
  formatRelativeArabicDate,
  normArabic,
} from "@/lib/arabic";
import { usePlayer } from "@/components/player/PlayerContext";
import { VideoCard } from "@/components/video/VideoCard";
import { ClipEditor } from "@/components/video/ClipEditor";
import { QuoteModal } from "@/components/modals/QuoteModal";
import { ClientStore, subscribeStore } from "@/lib/client/store";
import { AlgoEngine } from "@/lib/client/algo";
import { pickQuestion, rememberAnswer, type Question } from "@/lib/client/questions";
import { activeSeries, composeRelated, loadFeedPool, rememberSeries } from "@/lib/client/related";
import { PageSkeleton } from "@/components/ui/Skeleton";
import { VerifiedBadge, isVerified } from "@/components/ui/VerifiedBadge";

const DUAS = [
  "جزاك الله خيرًا",
  "نفعك الله به",
  "زادك الله علمًا",
  "بارك الله فيك",
  "جعله في ميزانك",
  "ربنا يكرمك",
];

type AskPhase = "ask" | "picked" | "thanks" | "leaving" | "gone";


export default function WatchPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const searchParams = useSearchParams();
  const {
    playVideo,
    attachSlot,
    seekTo,
    setChapters,
    setClipRange,
    setUpNext,
    currentTime,
    showToast,
    createWatchRoom,
    joinWatchRoom,
  } = usePlayer();

  const [detail, setDetail] = useState<VideoDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [isLiked, setIsLiked] = useState(false);
  const [likeDua, setLikeDua] = useState<string | null>(null);
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  const [clipPanelOpen, setClipPanelOpen] = useState(false);
  const [clipStart, setClipStart] = useState(0);
  const [clipEnd, setClipEnd] = useState(30);
  const [quoteModalOpen, setQuoteModalOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareAtTime, setShareAtTime] = useState(false);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptQuery, setTranscriptQuery] = useState("");
  const [roomModalCode, setRoomModalCode] = useState<string | null>(null);
  /** The quick question: ask → picked (your answer lights up) → thanks (check draws in) → leaving (folds away) → gone */
  const [askPhase, setAskPhase] = useState<AskPhase>("ask");
  const [askPick, setAskPick] = useState<string | null>(null);
  /** Which quick question this video gets (one per video, the most useful one; null = already answered) */
  const [question, setQuestion] = useState<Question | null>(null);
  const askTimers = useRef<number[]>([]);
  const [feedPool, setFeedPool] = useState<VideoItem[]>([]);
  const seriesListRef = useRef<HTMLOListElement | null>(null);
  const [, setStoreTick] = useState(0);

  const playerSlotRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return subscribeStore(() => setStoreTick((n) => n + 1));
  }, []);

  // Join watch-together room if `?room=CODE` is in URL
  useEffect(() => {
    const rm = searchParams.get("room");
    if (rm) {
      joinWatchRoom(rm);
    }
  }, [searchParams, joinWatchRoom]);

  useEffect(() => {
    loadFeedPool().then(setFeedPool);
  }, []);

  // ?s= (timestamp links) and ?s=&e= (saved clips) are read here, in the same effect that starts the video,
  // so the start position goes straight into the player instead of racing it.
  const startParam = searchParams.get("s");
  const endParam = searchParams.get("e");
  useEffect(() => {
    let active = true;
    setLoading(true);
    const pl = activeSeries();
    fetch(`/api/videos/${encodeURIComponent(id)}${pl !== null ? `?pl=${pl}` : ""}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: VideoDetailResponse | null) => {
        if (!active) return;
        setDetail(data);
        if (data?.video) {
          ClientStore.pushHistory(data.video.id);
          setIsLiked(ClientStore.hasInList("liked", data.video.id));
          setIsSubscribed(ClientStore.isSubscribed(data.video.c));
          const s = startParam !== null ? Number(startParam) : NaN;
          const e = endParam !== null ? Number(endParam) : NaN;
          const hasStart = Number.isFinite(s) && s >= 0;
          const hasClip = hasStart && Number.isFinite(e) && e > s;
          playVideo(data.video, hasStart ? Math.floor(s) : undefined);
          setChapters(data.chapters || []);
          if (hasClip) {
            setClipStart(Math.floor(s));
            setClipEnd(Math.floor(e));
            setClipRange([Math.floor(s), Math.floor(e)]);
          } else {
            setClipStart(0);
            setClipEnd(Math.min(data.video.d || 60, 60));
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id, startParam, endParam, playVideo, setChapters, setClipRange]);

  // Suggestions: max 3 of the same kind, the rest from the main feed engine
  const relatedList = useMemo(
    () =>
      detail?.video
        ? composeRelated(detail.video, detail.related || [], detail.series?.nextVideo || null, feedPool)
        : [],
    [detail, feedPool]
  );

  // What plays the moment this video ends: the next episode, else the first suggestion
  useEffect(() => {
    if (!detail?.video) return;
    setUpNext(detail.series?.nextVideo || relatedList[0] || null);
  }, [detail, relatedList, setUpNext]);

  // Keep the series we're in as the context for the next episodes; the list starts closed and centers the current episode when opened
  const centerSeries = () => {
    const list = seriesListRef.current;
    const on = list?.querySelector<HTMLLIElement>("li.on");
    if (list && on) list.scrollTop = on.offsetTop - list.offsetTop - list.clientHeight / 2 + on.clientHeight / 2;
  };
  useEffect(() => {
    if (detail?.series) rememberSeries(detail.series.id);
    centerSeries();
  }, [detail]);

  // A new video asks again
  useEffect(() => {
    askTimers.current.forEach((t) => window.clearTimeout(t));
    askTimers.current = [];
    setAskPhase("ask");
    setAskPick(null);
    setQuestion(detail?.video ? pickQuestion(detail.video, AlgoEngine.labels(), ClientStore.getList("history").length) : null);
  }, [detail?.video?.id]);
  useEffect(() => () => askTimers.current.forEach((t) => window.clearTimeout(t)), []);

  // Attach global VideoDock to `#player` slot on mount, detach to mini-player on unmount
  useEffect(() => {
    if (!detail?.video || !playerSlotRef.current) return;
    attachSlot(playerSlotRef.current);
    return () => {
      attachSlot(null);
    };
  }, [detail?.video, attachSlot]);

  const handleToggleLike = () => {
    if (!detail?.video) return;
    const on = ClientStore.toggleList("liked", detail.video.id);
    setIsLiked(on);
    AlgoEngine.recordLike(detail.video, on);
    if (on) {
      const dua = DUAS[Math.floor(Math.random() * DUAS.length)];
      setLikeDua(dua);
      setTimeout(() => setLikeDua(null), 1800);
    }
  };

  const handleToggleSubscribe = () => {
    if (!detail?.video) return;
    const on = ClientStore.toggleSub(detail.video.c);
    setIsSubscribed(on);
    showToast(on ? `اشتركت في ${detail.video.c}` : "ألغيت الاشتراك");
  };

  const handleSaveClip = (start: number, end: number, clipName: string) => {
    if (!detail?.video) return;
    const s = Math.max(0, Math.floor(start));
    const e = Math.max(s + 1, Math.floor(end));
    ClientStore.saveClip({
      vid: detail.video.id,
      t: detail.video.t,
      c: detail.video.c,
      s,
      e,
      name: clipName.trim() || detail.video.t.slice(0, 50),
    });
    setClipRange([s, e]);
    seekTo(s);
    showToast("اتحفظ المقطع في مكتبتك");
    setClipPanelOpen(false);
  };

  const handleSubmitAudienceAnswer = async (ans: string) => {
    if (!detail?.video || !question || askPhase !== "ask") return;
    rememberAnswer(detail.video, question, ans);
    setAskPick(ans);
    setAskPhase("picked");
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const at = (ms: number, phase: AskPhase) => askTimers.current.push(window.setTimeout(() => setAskPhase(phase), reduce ? 0 : ms));
    at(520, "thanks");
    at(3300, "leaving");
    at(3800, "gone");
    navigator.vibrate?.(12);
    // Questions about you stay on this device and teach your feed directly
    if (question.scope === "me") {
      if (question.key === "more") AlgoEngine.recordMore(detail.video, ans);
      return;
    }
    try {
      await fetch("/api/label", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vid: detail.video.id,
          ch: detail.video.c,
          q: question.key,
          a: [ans],
        }),
      });
    } catch {}
  };

  const queue = ClientStore.getQueue();
  const playlists = ClientStore.getPlaylists();

  const filteredTranscript = useMemo(() => {
    if (!detail?.transcript?.lines) return [];
    const q = normArabic(transcriptQuery.trim());
    if (!q) return detail.transcript.lines;
    return detail.transcript.lines.filter((l) =>
      normArabic(l.x).includes(q)
    );
  }, [detail?.transcript?.lines, transcriptQuery]);

  if (loading) {
    return <PageSkeleton kind="watch" />;
  }

  if (!detail?.video) {
    return <p className="pad">الفيديو غير موجود.</p>;
  }

  const { video, series, related, comments, description, chapters, transcript } =
    detail;
  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/watch/${video.id}${
          shareAtTime ? `?s=${Math.floor(currentTime)}&e=${video.d || 3600}` : ""
        }`
      : "";

  const seriesDoneCount = series
    ? series.videos.filter(
        (ep) => (ClientStore.getProgress(ep.id)?.[1] ?? 0) >= 0.9
      ).length
    : 0;

  return (
    <div className="watch">
      <div>
        {/* VideoDock mounts directly over this 16:9 slot */}
        <div ref={playerSlotRef} className="player" id="player" />

        {/* Clip editor: drag both ends on a zoomed track; the video jumps to the frame you're on */}
        {clipPanelOpen && (
          <ClipEditor
            duration={video.d}
            startAt={clipStart}
            currentTime={currentTime}
            seekTo={seekTo}
            onPreview={(s, e) => {
              setClipRange([s, e]);
              seekTo(s);
            }}
            onSave={handleSaveClip}
            onCopyLink={(s, e) => {
              const url = `${window.location.origin}/watch/${encodeURIComponent(video.id)}?s=${s}&e=${e}`;
              navigator.clipboard
                ?.writeText(url)
                .then(() => showToast("اتنسخ رابط المقطع، ابعته لأي حد"))
                .catch(() => showToast(url, 6000));
            }}
            onClose={() => {
              setClipPanelOpen(false);
              setClipRange(null);
            }}
          />
        )}

        <h1>{video.t}</h1>

        <div className="owner-row">
          <div className="owner">
            <Link
              className="owner-link"
              href={`/channel/${encodeURIComponent(video.c)}`}
            >
              <span className="avatar">{video.c.slice(0, 1)}</span>
              <span>
                <b><span className="nm">{video.c}</span>{isVerified(video.c) && <VerifiedBadge />}</b>
                <small className="muted">{video.tp}</small>
              </span>
            </Link>
            <button
              type="button"
              className={`btn subscribe ${isSubscribed ? "on" : ""}`}
              onClick={handleToggleSubscribe}
            >
              {isSubscribed ? "مشترك ✓" : "اشترك"}
            </button>
          </div>

          <div className="actions">
            <button
              type="button"
              className={`btn like-btn ${isLiked ? "on" : ""} ${
                likeDua ? "pop" : ""
              }`}
              aria-pressed={isLiked}
              onClick={handleToggleLike}
            >
              <span className="lk-heart">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 20.6 10.6 19.3C5.6 14.8 2.3 11.8 2.3 8.1 2.3 5.1 4.6 2.8 7.6 2.8c1.7 0 3.3.8 4.4 2.1 1.1-1.3 2.7-2.1 4.4-2.1 3 0 5.3 2.3 5.3 5.3 0 3.7-3.3 6.7-8.3 11.2L12 20.6z" />
                </svg>
              </span>
              <span className="lk-lbl">استفدت منه</span>
              {likeDua && <span className="lk-toast">{likeDua}</span>}
            </button>


            <button
              type="button"
              className="btn icon-btn act-share"
              onClick={() => setShareModalOpen(true)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M14 4l7 7-7 7v-4.1c-5 0-8.5 1.6-11 5.1 1-5 4-10 11-11V4z" />
              </svg>
              <span>مشاركة</span>
            </button>

            <button
              type="button"
              className="btn icon-btn act-clip"
              onClick={() => {
                setClipStart(Math.floor(currentTime));
                setClipEnd(
                  Math.min(video.d || 3600, Math.floor(currentTime) + 30)
                );
                setClipPanelOpen((prev) => !prev);
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9.6 7.6A3.5 3.5 0 1 0 8 9.3l2.4 2.7-2.4 2.7a3.5 3.5 0 1 0 1.6 1.7l2.4-2.7 6.6 7.3H22L9.6 7.6zM6.5 8a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm0 11a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zM18.6 3l-5.2 5.8 1.6 1.7L22 3h-3.4z" />
              </svg>
              <span>قص</span>
            </button>

            <button
              type="button"
              className="btn icon-btn act-quote"
              onClick={() => setQuoteModalOpen(true)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 17h4l2-4V7H5v6h3l-2 4zm8 0h4l2-4V7h-6v6h3l-2 4z" />
              </svg>
              <span>اقتباس</span>
            </button>

            <button
              type="button"
              className="btn icon-btn act-save"
              onClick={() => setSaveModalOpen(true)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 4h14v17l-7-4-7 4V4zm2 2v11.6l5-2.9 5 2.9V6H7z" />
              </svg>
              <span>حفظ</span>
            </button>

            <div className="more-wrap">
              <button
                type="button"
                className="btn icon-btn more-btn"
                aria-label="المزيد"
                onClick={() => setMoreMenuOpen((prev) => !prev)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 10.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zm6 0a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zm6 0a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6z" />
                </svg>
                <span className="more-lbl">المزيد</span>
              </button>
              {moreMenuOpen && (
                <div className="dl-menu more-menu">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setTranscriptOpen((prev) => !prev);
                    }}
                  >
                    <b>النص المكتوب</b>
                    <small>الكلام بالتوقيت وتدوّر جواه</small>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setMoreMenuOpen(false);
                      const code = await createWatchRoom(video);
                      if (code) setRoomModalCode(code);
                    }}
                  >
                    <b>اتفرج مع صاحبك</b>
                    <small>نفس الفيديو في نفس اللحظة</small>
                  </button>
                </div>
              )}
            </div>

            {series?.nextVideo && (
              <Link className="btn act-next" href={`/watch/${series.nextVideo.id}`} replace onClick={() => rememberSeries(series.id)}>
                الحلقة اللي بعدها →
              </Link>
            )}
          </div>
        </div>

        {/* Description & Chapters */}
        {(video.dt || description || chapters.length > 0) && (
          <div className={`desc ${descOpen ? "open" : ""}`} id="desc">
            {video.dt && <b>{formatRelativeArabicDate(video.dt)}</b>}
            {(description || chapters.length > 0) && (
              <div className="desc-body">
                {description && <div className="desc-text">{description}</div>}
                {chapters.length > 0 && (
                  <div className="chapters">
                    <h4>الفصول</h4>
                    {chapters.map((ch, idx) => (
                      <a
                        key={idx}
                        href="#"
                        onClick={(e) => {
                          e.preventDefault();
                          seekTo(ch.t);
                        }}
                      >
                        <span>{formatDuration(ch.t)}</span>
                        {ch.title}
                      </a>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className="desc-more"
                  onClick={() => setDescOpen((prev) => !prev)}
                >
                  {descOpen ? "عرض أقل" : "المزيد"}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Viewer Feedback Card (ask): answer lights up, turns into a thank-you, then folds away */}
        {question && askPhase !== "gone" && (
          <div className={`ask-fold ${askPhase === "leaving" ? "out" : ""}`}>
            <div className="ask-fold-in">
              {askPhase === "ask" || askPhase === "picked" ? (
                <div className={`ask ${askPhase === "picked" ? "picked" : ""}`}>
                  <div className="ask-head">
                    <small className="ask-eyebrow">سؤال سريع · ثانية واحدة</small>
                    <b>
                      <span className="ask-pre">سؤال سريع: </span>{question.text}
                    </b>
                  </div>
                  <div className="ob-chips ask-opts" style={{ marginTop: 8 }}>
                    {question.options.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        className={`ob-chip ${askPick === opt ? "chosen" : ""}`}
                        aria-pressed={askPick === opt}
                        disabled={askPhase !== "ask"}
                        onClick={() => handleSubmitAudienceAnswer(opt)}
                      >
                        {askPick === opt && (
                          <svg className="ask-tick" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M5 12.5l4.2 4.2L19 7" />
                          </svg>
                        )}
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="ask done" role="status">
                  <svg className="ask-check" viewBox="0 0 52 52" aria-hidden="true">
                    <circle cx="26" cy="26" r="23" />
                    <path d="M15 27l7.5 7.5L37 19" />
                  </svg>
                  <div>
                    <b>جزاك الله خيرًا</b>
                    <span>{question.thanks}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Series Accordion */}
        {series && series.videos.length > 0 && (
          <details className="series" onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && centerSeries()}>
            <summary>
              {series.title} ({seriesDoneCount} من {series.videos.length} مكتمل)
            </summary>
            <ol ref={seriesListRef}>
              {series.videos.map((ep) => (
                <li key={ep.id} className={ep.id === video.id ? "on" : ""}>
                  <Link href={`/watch/${ep.id}`} replace onClick={() => rememberSeries(series.id)}>
                    {ep.t} <small className="muted">({formatDuration(ep.d)})</small>
                  </Link>
                </li>
              ))}
            </ol>
          </details>
        )}

      </div>

      {/* Sidebar: Transcript + Queue + Related Videos */}
      <div className="side-list">
        {transcriptOpen && (
          <div className="tr">
            <div className="tr-head">
              <b>النص المكتوب</b>
              <button
                type="button"
                aria-label="قفل"
                onClick={() => setTranscriptOpen(false)}
              >
                ✕
              </button>
            </div>
            {transcript?.lines?.length ? (
              <>
                <input
                  className="tr-find"
                  type="search"
                  placeholder="دوّر في النص…"
                  value={transcriptQuery}
                  onChange={(e) => setTranscriptQuery(e.target.value)}
                />
                <div className="tr-lines" dir="auto">
                  {filteredTranscript.map((l, idx) => (
                    <a
                      key={idx}
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        seekTo(l.t);
                      }}
                    >
                      <span>{formatDuration(l.t)}</span>
                      <p>{l.x}</p>
                    </a>
                  ))}
                </div>
              </>
            ) : (
              <p className="muted">الفيديو ده مفيهوش نص مكتوب محفوظ حالياً.</p>
            )}
          </div>
        )}

        {queue.length > 0 && (
          <div className="series" style={{ marginBottom: 16 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <b>قائمة الانتظار ({queue.length})</b>
              <button
                type="button"
                className="link-btn"
                onClick={() => ClientStore.clearQueue()}
              >
                مسح
              </button>
            </div>
            <ol>
              {queue.map((qv) => (
                <li key={qv.id}>
                  <Link href={`/watch/${qv.id}`}>{qv.t}</Link>
                </li>
              ))}
            </ol>
          </div>
        )}

        {relatedList.map((rv) => (
          <VideoCard key={rv.id} video={rv} />
        ))}
      </div>

      {/* Comments: the very last thing on the page (on phones, after the suggested videos) */}
      {comments.length > 0 && (
        <div id="comments" className="w-comments">
          <h2 className="sec">التعليقات</h2>
          {comments.map((c, idx) => (
            <div key={idx} className="cmt">
              <b>{c.a.replace(/^@/, "")}</b>
              <p>{c.t}</p>
            </div>
          ))}
        </div>
      )}

      {/* Quote Generator Modal */}
      {quoteModalOpen && (
        <QuoteModal
          video={video}
          onClose={() => setQuoteModalOpen(false)}
        />
      )}

      {/* Share Modal */}
      {shareModalOpen && (
        <div
          className="modal"
          onClick={(e) =>
            e.target === e.currentTarget && setShareModalOpen(false)
          }
        >
          <div className="modal-box share-box">
            <h3>مشاركة</h3>
            <div className="share-link">
              <input readOnly dir="ltr" value={shareUrl} />
              <button
                type="button"
                className="btn gold"
                onClick={() => {
                  navigator.clipboard?.writeText(shareUrl).catch(() => {});
                  showToast("اتنسخ اللينك");
                }}
              >
                نسخ
              </button>
            </div>
            {currentTime > 5 && (
              <label className="pl-row" style={{ marginTop: 12 }}>
                <input
                  type="checkbox"
                  checked={shareAtTime}
                  onChange={(e) => setShareAtTime(e.target.checked)}
                />{" "}
                ابدأ من {formatDuration(currentTime)}
              </label>
            )}
            <div className="modal-bar">
              <button
                type="button"
                className="btn"
                onClick={() => setShareModalOpen(false)}
              >
                قفل
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save to Playlist Modal */}
      {saveModalOpen && (
        <div
          className="modal"
          onClick={(e) =>
            e.target === e.currentTarget && setSaveModalOpen(false)
          }
        >
          <div className="modal-box">
            <h3>احفظ في...</h3>
            <label className="pl-row">
              <input
                type="checkbox"
                checked={ClientStore.hasInList("later", video.id)}
                onChange={() => ClientStore.toggleList("later", video.id)}
              />{" "}
              شاهد لاحقًا
            </label>
            {Object.keys(playlists).map((plName) => (
              <label key={plName} className="pl-row">
                <input
                  type="checkbox"
                  checked={(playlists[plName] || []).includes(video.id)}
                  onChange={() =>
                    ClientStore.toggleInPlaylist(plName, video.id)
                  }
                />{" "}
                {plName}
              </label>
            ))}
            <div className="share-link" style={{ marginTop: 12 }}>
              <input
                placeholder="اسم قائمة جديدة…"
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
              />
              <button
                type="button"
                className="btn gold"
                onClick={() => {
                  const name = newPlaylistName.trim();
                  if (!name) return;
                  ClientStore.toggleInPlaylist(name, video.id);
                  setNewPlaylistName("");
                }}
              >
                إضافة
              </button>
            </div>
            <div className="modal-bar">
              <button
                type="button"
                className="btn"
                onClick={() => setSaveModalOpen(false)}
              >
                تم
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Watch-Together Room Created Modal */}
      {roomModalCode && (
        <div
          className="modal"
          onClick={(e) =>
            e.target === e.currentTarget && setRoomModalCode(null)
          }
        >
          <div className="modal-box">
            <h3>اتفرج مع صاحبك</h3>
            <p className="muted">
              ابعت اللينك ده لصاحبك. أي حد فيكم يشغّل أو يوقف أو يقدّم، التاني
              بيمشي معاه.
            </p>
            <div className="share-link">
              <input
                readOnly
                dir="ltr"
                value={`${window.location.origin}/watch/${video.id}?room=${roomModalCode}`}
              />
              <button
                type="button"
                className="btn gold"
                onClick={() => {
                  navigator.clipboard
                    ?.writeText(
                      `${window.location.origin}/watch/${video.id}?room=${roomModalCode}`
                    )
                    .catch(() => {});
                  showToast("اتنسخ اللينك");
                }}
              >
                نسخ
              </button>
            </div>
            <div className="modal-bar">
              <button
                type="button"
                className="btn"
                onClick={() => setRoomModalCode(null)}
              >
                تمام
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
