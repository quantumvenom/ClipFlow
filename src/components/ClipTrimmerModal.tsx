import { Glossary } from "./ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { assetUrl, clipflow } from "../lib/bridge";
import type { ClipMetadata } from "../lib/types";
import { clamp, formatBytes, formatTimecode } from "../lib/format";
import { cn } from "../utils/cn";

type Thumb = "start" | "end" | "playhead" | null;

export interface TrimmerAction {
  type: "copy" | "save" | "discard" | "reveal";
}

interface Props {
  clip: ClipMetadata;
  flushMs?: number;
  busy?: boolean;
  /** Trim + save. Resolves once the backend stream-copy finishes. */
  onSaveTrimmed: (start: number, end: number) => Promise<void> | void;
  onCopy: () => Promise<void> | void;
  onReveal: () => Promise<void> | void;
  onOpenExternal: () => Promise<void> | void;
  onRename: (newName: string) => Promise<void> | void;
  /** Current frame → PNG data URL (hardware decode on native). */
  onSnapshot: (pngBase64: string) => Promise<void> | void;
  /** Cuts the clip in two at the playhead (two stream-copy trims). */
  onSplit: (splitSeconds: number) => Promise<void> | void;
  /** Exports the selection as an animated GIF (native; errors toast in App). */
  onExportGif: (start: number, end: number, width: number, fps: number) => Promise<void> | void;
  onDiscard: () => Promise<void> | void;
  onClose: () => void;
  /** Stars / unstars this clip (persisted in the local sidecar store). */
  onToggleFavorite: () => Promise<void> | void;
  /** Replaces this clip's custom tags. */
  onUpdateTags: (tags: string[]) => Promise<void> | void;
}

const HANDLE_W = 14;

export default function ClipTrimmerModal({
  clip,
  flushMs,
  busy,
  onSaveTrimmed,
  onCopy,
  onReveal,
  onOpenExternal,
  onRename,
  onSnapshot,
  onSplit,
  onExportGif,
  onDiscard,
  onClose,
  onToggleFavorite,
  onUpdateTags,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const [duration, setDuration] = useState(Math.max(clip.duration_seconds, 0.1));
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(Math.max(clip.duration_seconds, 0.1));
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [dragging, setDragging] = useState<Thumb>(null);
  const [muted, setMuted] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(clip.file_name);
  const [tagDraft, setTagDraft] = useState("");
  const [gifOpen, setGifOpen] = useState(false);
  const [gifWidth, setGifWidth] = useState(480);
  const [gifFps, setGifFps] = useState(15);

  const src = clip.preview_url ?? assetUrl(clip.path);
  const hasVideo = src.length > 0;

  // ------------------------------------------------------------- metadata
  useEffect(() => {
    setStart(0);
    setEnd(Math.max(clip.duration_seconds, 0.1));
    setPlayhead(0);
    setDuration(Math.max(clip.duration_seconds, 0.1));
    setNameDraft(clip.file_name);
    setRenaming(false);
  }, [clip.id, clip.duration_seconds, clip.file_name]);

  const commitRename = useCallback(() => {
    const next = nameDraft.trim();
    if (!next || next === clip.file_name) {
      setNameDraft(clip.file_name);
      setRenaming(false);
      return;
    }
    void run("Renaming…", async () => {
      try {
        await onRename(next);
      } finally {
        setRenaming(false);
      }
    });
  }, [nameDraft, clip.file_name, onRename]);

  const handleLoadedMetadata = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    // Non-finalised WebM (browser simulation) reports Infinity; fall back to
    // the duration the engine reported.
    const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : clip.duration_seconds;
    const safe = Math.max(d, 0.1);
    setDuration(safe);
    setEnd((prev) => (prev <= 0.11 || prev > safe ? safe : prev));
  }, [clip.duration_seconds]);

  // ------------------------------------------------------- playback loop
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    let raf = 0;
    const tick = () => {
      if (!videoRef.current) return;
      const t = videoRef.current.currentTime;
      setPlayhead(t);
      if (t >= end - 0.02) {
        videoRef.current.currentTime = start;
        if (!videoRef.current.paused) void videoRef.current.play().catch(() => undefined);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [start, end]);

  const seek = useCallback((t: number) => {
    const v = videoRef.current;
    if (!v) return;
    try {
      v.currentTime = t;
    } catch {
      /* seeking a streaming blob can throw before it is seekable */
    }
    setPlayhead(t);
  }, []);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (v.currentTime < start || v.currentTime > end) v.currentTime = start;
      void v.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    } else {
      v.pause();
      setPlaying(false);
    }
  }, [start, end]);

  // ------------------------------------------------------- thumb dragging
  const positionFromEvent = useCallback(
    (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect) return 0;
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
      return ratio * duration;
    },
    [duration],
  );

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const t = positionFromEvent(e.clientX);
      if (dragging === "start") {
        const next = clamp(t, 0, end - 0.2);
        setStart(next);
        seek(next);
      } else if (dragging === "end") {
        const next = clamp(t, start + 0.2, duration);
        setEnd(next);
        seek(Math.max(start, next - 0.15));
      } else {
        seek(clamp(t, start, end));
      }
    };
    const up = () => setDragging(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [dragging, positionFromEvent, start, end, duration, seek]);

  // ------------------------------------------------------------- shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Never hijack keys while the rename input (or any other field) is focused.
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "i" || e.key === "I") {
        setStart(clamp(playhead, 0, end - 0.2));
      } else if (e.key === "o" || e.key === "O") {
        setEnd(clamp(playhead, start + 0.2, duration));
      } else if (e.key === "ArrowLeft") {
        seek(clamp(playhead - (e.shiftKey ? 1 : 1 / 60), start, end));
      } else if (e.key === "ArrowRight") {
        seek(clamp(playhead + (e.shiftKey ? 1 : 1 / 60), start, end));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, togglePlay, playhead, start, end, duration, seek]);

  const selectionSeconds = Math.max(end - start, 0);
  const estimatedBytes = useMemo(
    () =>
      clip.duration_seconds > 0
        ? Math.round(clip.size_bytes * (selectionSeconds / clip.duration_seconds))
        : clip.size_bytes,
    [clip.size_bytes, clip.duration_seconds, selectionSeconds],
  );

  const pct = (t: number) => `${clamp((t / duration) * 100, 0, 100)}%`;

  const run = async (label: string, fn: () => Promise<void> | void) => {
    setStatus(label);
    try {
      await fn();
    } finally {
      setStatus(null);
    }
  };

  /** Grabs the current frame (hardware decode on native; canvas in browser). */
  const takeSnapshot = () => {
    const v = videoRef.current;
    if (!v) return;
    void run("Capturing frame…", () =>
      clipflow
        .extractFramePng(clip.path, playhead, 0)
        .then((png) => onSnapshot(png)),
    );
  };

  // Ticks every ~1/10 of the timeline.
  const ticks = useMemo(() => {
    const count = 10;
    return Array.from({ length: count + 1 }, (_, i) => (duration * i) / count);
  }, [duration]);

  return (
    // The overlay scrolls (instead of the app behind it) so the trimmer stays
    // reachable on short windows — App locks the gallery scroll while open.
    <div className="fixed inset-0 z-50 overflow-y-auto p-4">
      <div
        className="animate-fade fixed inset-0 bg-ink/45"
        onClick={onClose}
      />

      <div className="relative flex min-h-full items-center justify-center">
        <div className="animate-pop panel relative z-10 flex w-full max-w-4xl flex-col rounded-md">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-edge px-5 py-3">
          <div className="flex items-center gap-3">
            <span className="h-2.5 w-2.5 rounded-full bg-active" />
            <div>
              <div className="font-mono text-[11px] font-semibold tracking-[0.24em] text-ink">
                QUICK TRIM
              </div>
              {renaming ? (
                <input
                  name="clip-rename"
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitRename();
                    } else if (e.key === "Escape") {
                      setNameDraft(clip.file_name);
                      setRenaming(false);
                    }
                  }}
                  onBlur={commitRename}
                  className="mt-0.5 w-full max-w-[42ch] rounded border border-edge-strong bg-inset px-1.5 py-0.5 font-mono text-[11px] text-ink outline-none"
                  spellCheck={false}
                />
              ) : (
                <button
                  onClick={() => {
                    setNameDraft(clip.file_name);
                    setRenaming(true);
                  }}
                  title="Rename clip"
                  className="group mt-0.5 max-w-[46ch] truncate font-mono text-[11px] text-secondary transition hover:text-ink"
                >
                  {clip.file_name}
                  <span className="ml-2 text-[9px] tracking-[0.14em] text-secondary transition group-hover:text-ink">
                    RENAME ↵
                  </span>
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            {typeof flushMs === "number" && (
              <span className="rounded-full border border-edge-strong bg-active px-2.5 py-1 font-mono text-[10px] tracking-[0.14em] text-healthy">
                FLUSHED IN {flushMs.toFixed(1)} MS
              </span>
            )}
            <button
              onClick={() => void onToggleFavorite()}
              title={clip.favorite ? "Remove from favourites" : "Add to favourites"}
              className={cn(
                "no-drag grid h-7 w-7 place-items-center rounded-md border text-[13px] transition",
                clip.favorite
                  ? "border-edge-strong bg-active text-warning"
                  : "border-edge text-secondary hover:border-edge-strong hover:text-warning",
              )}
            >
              {clip.favorite ? "★" : "☆"}
            </button>
            <button
              onClick={onClose}
              className="no-drag grid h-7 w-7 place-items-center rounded-md border border-edge text-secondary transition hover:border-edge-strong hover:text-danger"
              aria-label="Close trimmer"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Tags editor */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-edge bg-inset px-4 py-2.5">
          <span className="font-mono text-[9px] tracking-[0.18em] text-secondary">TAGS</span>
          {clip.tags.map((t) => (
            <span
              key={t}
              className="group flex items-center gap-1 rounded-full border border-edge-strong bg-active px-2.5 py-0.5 font-mono text-[10px] text-ink"
            >
              #{t}
              <button
                onClick={() => void onUpdateTags(clip.tags.filter((x) => x !== t))}
                title={`Remove tag ${t}`}
                className="text-ink transition hover:text-danger"
              >
                ✕
              </button>
            </span>
          ))}
          <input
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              const tag = tagDraft.trim();
              if (!tag || clip.tags.includes(tag)) {
                setTagDraft("");
                return;
              }
              void onUpdateTags([...clip.tags, tag]);
              setTagDraft("");
            }}
            placeholder="+ add tag…"
            spellCheck={false}
            className="w-28 rounded-full border border-edge bg-inset px-2.5 py-0.5 font-mono text-[10px] text-ink outline-none transition placeholder:text-secondary focus:border-edge-strong"
          />
        </div>

        {/* Player */}
        <div className="relative aspect-video w-full bg-inset">
          {hasVideo ? (
            <video
              ref={videoRef}
              src={src}
              className="h-full w-full object-contain"
              onLoadedMetadata={handleLoadedMetadata}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onClick={togglePlay}
              muted={muted}
              playsInline
              autoPlay
              loop={false}
            />
          ) : (
            <div className="grid h-full w-full place-items-center text-center">
              <div>
                <div className="font-mono text-sm text-secondary">NO PREVIEW STREAM</div>
                <div className="mt-1 font-mono text-[11px] text-secondary">{clip.path}</div>
              </div>
            </div>
          )}

          {/* Overlay HUD */}
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between p-3 font-mono text-[10px] tracking-[0.14em] text-ink">
            <span className="rounded bg-inset px-2 py-1">
              {clip.width}×{clip.height} · {clip.fps} FPS · {clip.has_audio ? "AAC 48 kHz" : "NO AUDIO"}
            </span>
            <span className="rounded bg-inset px-2 py-1">{formatBytes(clip.size_bytes)}</span>
          </div>

          <button
            onClick={togglePlay}
            className={cn(
              "absolute inset-0 grid place-items-center transition",
              playing ? "opacity-0 hover:opacity-100" : "opacity-100",
            )}
          >
            <span className="grid h-14 w-14 place-items-center rounded-full border border-edge-strong bg-inset text-xl text-ink">
              {playing ? "❚❚" : "▶"}
            </span>
          </button>
        </div>

        {/* Timeline */}
        <div className="space-y-3 px-5 pt-4">
          <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.18em] text-secondary">
            <span>
              in <span className="text-ink">{formatTimecode(start)}</span>
            </span>
            <span className="text-secondary">
              selection{" "}
              <span className="text-healthy">{formatTimecode(selectionSeconds)}</span> ·{" "}
              <span className="text-ink">~{formatBytes(estimatedBytes)}</span>
            </span>
            <span>
              out <span className="text-ink">{formatTimecode(end)}</span>
            </span>
          </div>

          <div
            ref={trackRef}
            className="relative h-16 cursor-pointer select-none rounded-md border border-edge bg-inset"
            onPointerDown={(e) => {
              const t = positionFromEvent(e.clientX);
              setDragging("playhead");
              seek(clamp(t, start, end));
            }}
          >
            {/* Waveform-ish density bars derived deterministically from the id */}
            <div className="pointer-events-none absolute inset-0 flex items-end gap-[2px] overflow-hidden rounded-md px-1 pb-1 opacity-45">
              {Array.from({ length: 120 }).map((_, i) => {
                const seed = (i * 9301 + clip.id.length * 49297) % 233280;
                const h = 12 + ((seed / 233280) * 78);
                return (
                  <span
                    key={i}
                    className="flex-1 rounded-sm bg-secondary"
                    style={{ height: `${h}%` }}
                  />
                );
              })}
            </div>

            {/* Dimmed outside-selection regions */}
            <div
              className="pointer-events-none absolute inset-y-0 left-0 rounded-l-xl bg-base/65"
              style={{ width: pct(start) }}
            />
            <div
              className="pointer-events-none absolute inset-y-0 right-0 rounded-r-xl bg-base/65"
              style={{ width: `${clamp(((duration - end) / duration) * 100, 0, 100)}%` }}
            />

            {/* Selection band */}
            <div
              className="pointer-events-none absolute inset-y-0 border-y-2 border-secondary bg-active/35"
              style={{ left: pct(start), width: pct(end - start) }}
            />

            {/* Ticks */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-between px-1 font-mono text-[8px] text-secondary">
              {ticks.map((t, i) => (
                <span key={i}>{t.toFixed(0)}s</span>
              ))}
            </div>

            {/* Playhead */}
            <div
              className="pointer-events-none absolute inset-y-0 w-px bg-primary"
              style={{ left: pct(playhead) }}
            />

            {/* Thumbs */}
            <button
              onPointerDown={(e) => {
                e.stopPropagation();
                setDragging("start");
              }}
              className="absolute top-0 h-full cursor-ew-resize rounded-l-md border border-edge-strong bg-active transition hover:bg-hover"
              style={{ left: `calc(${pct(start)} - ${HANDLE_W / 2}px)`, width: HANDLE_W }}
              aria-label="Trim start"
            >
              <span className="mx-auto block h-6 w-px bg-secondary" />
            </button>
            <button
              onPointerDown={(e) => {
                e.stopPropagation();
                setDragging("end");
              }}
              className="absolute top-0 h-full cursor-ew-resize rounded-r-md border border-edge-strong bg-active transition hover:bg-hover"
              style={{ left: `calc(${pct(end)} - ${HANDLE_W / 2}px)`, width: HANDLE_W }}
              aria-label="Trim end"
            >
              <span className="mx-auto block h-6 w-px bg-secondary" />
            </button>
          </div>

          {/* Micro controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-secondary">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => setStart(clamp(playhead, 0, end - 0.2))}
                className="rounded border border-edge px-2 py-1 tracking-[0.12em] text-ink transition hover:border-edge-strong hover:text-ink"
              >
                SET IN · I
              </button>
              <button
                onClick={() => setEnd(clamp(playhead, start + 0.2, duration))}
                className="rounded border border-edge px-2 py-1 tracking-[0.12em] text-ink transition hover:border-edge-strong hover:text-ink"
              >
                SET OUT · O
              </button>
              {[5, 10, 15, 30].map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    const nextStart = clamp(duration - s, 0, Math.max(duration - 0.2, 0));
                    setStart(nextStart);
                    setEnd(duration);
                    seek(nextStart);
                  }}
                  className="rounded border border-edge px-2 py-1 tracking-[0.12em] transition hover:border-edge-strong hover:text-healthy"
                >
                  LAST {s}s
                </button>
              ))}
              <button
                onClick={() => {
                  setStart(0);
                  setEnd(duration);
                  seek(0);
                }}
                className="rounded border border-edge px-2 py-1 tracking-[0.12em] transition hover:border-edge-strong hover:text-ink"
              >
                RESET
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setMuted((m) => !m)}
                className="rounded border border-edge px-2 py-1 tracking-[0.12em] transition hover:border-edge-strong hover:text-ink"
              >
                {muted ? "UNMUTE" : "MUTE"}
              </button>
              <span>SPACE play · ←/→ frame step · ESC close</span>
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-edge bg-inset px-5 py-4">
          <div className="font-mono text-[10px] tracking-[0.14em] text-secondary">
            {status ? (
              <span className="text-ink">{status}</span>
            ) : (
              <Glossary term="Stream-Copy Trim" placement="above">Saves the selected footage without re-encoding. The start snaps to a nearby key frame.</Glossary>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => run("Discarding…", onDiscard)}
              disabled={busy}
              className="no-drag rounded-md border border-edge px-3.5 py-2 font-mono text-[11px] tracking-[0.14em] text-ink transition hover:border-edge-strong hover:text-danger disabled:opacity-50"
            >
              DISCARD
            </button>
            <button
              onClick={() => run("Revealing in Explorer…", onReveal)}
              disabled={busy}
              className="no-drag rounded-md border border-edge px-3.5 py-2 font-mono text-[11px] tracking-[0.14em] text-ink transition hover:border-edge-strong hover:text-ink disabled:opacity-50"
            >
              OPEN FOLDER
            </button>
            <button
              onClick={() => run("Opening in player…", onOpenExternal)}
              disabled={busy}
              className="no-drag rounded-md border border-edge px-3.5 py-2 font-mono text-[11px] tracking-[0.14em] text-ink transition hover:border-edge-strong hover:text-ink disabled:opacity-50"
            >
              ▶ PLAY
            </button>
            <button
              onClick={takeSnapshot}
              disabled={busy}
              className="no-drag rounded-md border border-edge px-3.5 py-2 font-mono text-[11px] tracking-[0.14em] text-ink transition hover:border-edge-strong hover:text-warning disabled:opacity-50"
            >
              ◉ SNAPSHOT PNG
            </button>
            <div className="relative">
              <button
                onClick={() => setGifOpen((v) => !v)}
                disabled={busy}
                className={cn(
                  "no-drag rounded-md border px-3.5 py-2 font-mono text-[11px] tracking-[0.14em] transition disabled:opacity-50",
                  gifOpen
                    ? "border-edge-strong bg-active text-healthy"
                    : "border-edge text-ink hover:border-edge-strong hover:text-healthy",
                )}
              >
                🎞 GIF
              </button>
              {gifOpen && (
                <div className="animate-pop absolute bottom-full right-0 z-20 mb-2 w-60 rounded-md border border-edge bg-inset p-3">
                  <div className="font-mono text-[9px] tracking-[0.2em] text-secondary">
                    EXPORT GIF — SHARE THE HIGHLIGHT
                  </div>
                  <div className="mt-2.5">
                    <div className="font-mono text-[9px] tracking-[0.14em] text-secondary">
                      WIDTH
                    </div>
                    <div className="mt-1 flex gap-1">
                      {[320, 480, 720].map((w) => (
                        <button
                          key={w}
                          onClick={() => setGifWidth(w)}
                          className={cn(
                            "flex-1 rounded-md border px-1 py-1 font-mono text-[10px] transition",
                            gifWidth === w
                              ? "border-edge-strong bg-active text-healthy"
                              : "border-edge text-secondary hover:border-edge-strong hover:text-ink",
                          )}
                        >
                          {w}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="mt-2">
                    <div className="font-mono text-[9px] tracking-[0.14em] text-secondary">FPS</div>
                    <div className="mt-1 flex gap-1">
                      {[10, 15, 20].map((f) => (
                        <button
                          key={f}
                          onClick={() => setGifFps(f)}
                          className={cn(
                            "flex-1 rounded-md border px-1 py-1 font-mono text-[10px] transition",
                            gifFps === f
                              ? "border-edge-strong bg-active text-healthy"
                              : "border-edge text-secondary hover:border-edge-strong hover:text-ink",
                          )}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setGifOpen(false);
                      void run(
                        "Exporting GIF…",
                        () => onExportGif(start, end, gifWidth, gifFps),
                      );
                    }}
                    disabled={selectionSeconds < 0.2}
                    className="mt-3 w-full rounded-md border border-edge-strong bg-active px-3 py-1.5 font-mono text-[11px] font-semibold tracking-[0.14em] text-healthy transition hover:bg-hover disabled:opacity-40"
                  >
                    EXPORT {selectionSeconds.toFixed(1)}s → GIF
                  </button>
                </div>
              )}
            </div>
            <button
              onClick={() => run("Copying to clipboard…", onCopy)}
              disabled={busy}
              className="no-drag rounded-md border border-edge-strong bg-active px-3.5 py-2 font-mono text-[11px] font-semibold tracking-[0.14em] text-ink transition hover:bg-hover disabled:opacity-50"
            >
              COPY VIDEO
            </button>
            <button
              onClick={() => run("Splitting at playhead…", () => onSplit(playhead))}
              disabled={busy || playhead < 0.2 || playhead > duration - 0.2}
              title="Cut the clip in two at the playhead (stream copy, no re-encode)"
              className="no-drag rounded-md border border-edge-strong bg-active px-3.5 py-2 font-mono text-[11px] font-semibold tracking-[0.14em] text-warning transition hover:bg-hover disabled:opacity-50"
            >
              ✂ SPLIT AT PLAYHEAD
            </button>
            <button
              onClick={() => run("Trimming (stream copy)…", () => onSaveTrimmed(start, end))}
              disabled={busy || selectionSeconds < 0.2}
              className="no-drag rounded-md border border-edge-strong bg-active px-4 py-2 font-mono text-[11px] font-semibold tracking-[0.14em] text-ink transition hover:bg-hover disabled:opacity-50"
            >
              SAVE TRIMMED
            </button>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}
