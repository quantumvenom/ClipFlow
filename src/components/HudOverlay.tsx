import { useEffect, useRef, useState } from "react";
import { clipflow } from "../lib/bridge";
import type { EngineStats } from "../lib/types";
import { cn } from "../utils/cn";

type SaveState = "idle" | "saving" | "ok" | "err";

/**
 * The always-on-top overlay. Runs inside the dedicated transparent "hud" window
 * (index.html?hud=1) and doubles as a control panel: save a clip, arm/disarm
 * the buffer — no alt-tab needed (same behaviour as the hotkeys: the deck is
 * never raised or focused). Draggable anywhere except the buttons.
 */
export default function HudOverlay() {
  const [stats, setStats] = useState<EngineStats | null>(null);
  const [save, setSave] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  // The real (possibly rebound) hotkeys, so the tooltips never lie.
  const [hotkeys, setHotkeys] = useState<{ save: string; toggle: string } | null>(null);
  const resetTimer = useRef<number | undefined>(undefined);
  const errTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let off: (() => void) | undefined;
    void clipflow.onStats((s) => setStats(s)).then((u) => (off = u));
    void clipflow
      .getSettings()
      .then((s) => setHotkeys({ save: s.hotkeySave, toggle: s.hotkeyToggle }))
      .catch(() => undefined);
    return () => {
      off?.();
      window.clearTimeout(resetTimer.current);
      window.clearTimeout(errTimer.current);
    };
  }, []);

  const armed = !!stats && (stats.state === "buffering" || stats.state === "flushing");
  const buffered = Math.floor(stats?.buffered_seconds ?? 0);
  const total = stats?.buffer_seconds ?? 60;
  const fps = stats?.capture_fps ?? stats?.target_fps ?? 0;
  const res = stats && stats.width > 0 ? `${stats.height}p${fps > 0 ? fps : ""}` : null;
  const mbps =
    stats && stats.bitrate_kbps > 0 ? `${Math.round(stats.bitrate_kbps / 1000)}Mb/s` : null;

  // The save button is only useful (and safe) while a buffer is armed AND a
  // game is actually being captured — with privacy active the ring is empty.
  const recording = armed && !stats?.privacy_active;
  const canSave = recording;

  const handleSave = async () => {
    // Not armed / privacy: the click stays silent — the hover title explains
    // why (a real `disabled` attribute would hide that title in WebView2).
    if (!canSave || save === "saving" || toggling) return;
    setSave("saving");
    setSaveError(null);
    try {
      // triggered_by "hud" behaves like the hotkey: the deck is never raised,
      // no trimmer opens, and the main window still toasts the saved clip.
      await clipflow.saveInstantReplay(undefined, "hud");
      setSave("ok");
    } catch (e) {
      setSaveError(String(e));
      setSave("err");
    } finally {
      window.clearTimeout(resetTimer.current);
      resetTimer.current = window.setTimeout(() => setSave("idle"), 1800);
    }
  };

  const handleToggle = async () => {
    if (toggling) return;
    setToggling(true);
    setToggleError(null);
    try {
      if (armed) {
        await clipflow.stopBuffer();
      } else {
        // Re-arm with the persisted capture settings — exactly what the deck's
        // toggle does; never guess from possibly-stale stats.
        const s = await clipflow.getSettings();
        await clipflow.startBuffer(s.bufferSeconds, s.targetFps);
      }
    } catch (e) {
      setToggleError(String(e));
    } finally {
      setToggling(false);
      window.clearTimeout(errTimer.current);
      errTimer.current = window.setTimeout(() => setToggleError(null), 3000);
    }
  };

  return (
    <div
      // Drag anywhere on the HUD to move it (left button only). The buttons
      // stop propagation so a click never turns into a drag.
      onMouseDown={(e) => {
        if (e.button === 0) void clipflow.startDragging();
      }}
      className="flex h-screen w-screen select-none items-center justify-center overflow-hidden bg-transparent font-mono"
      style={{ cursor: "grab" }}
    >
      <div
        className="flex h-[48px] items-center gap-2.5 rounded-full border border-edge-strong bg-base px-4 text-ink"
      >
        <span
          className={cn(
            "h-2.5 w-2.5 shrink-0 rounded-full",
            recording
              ? "bg-danger"
              : "bg-edge-strong",
          )}
        />
        <span
          className={cn(
            "text-[13px] font-semibold tracking-[0.18em]",
            recording ? "text-danger" : "text-ink",
          )}
        >
          {stats?.privacy_active ? "PAUSED" : armed ? "REC" : "STANDBY"}
        </span>

        <span className="text-[12px] tracking-[0.1em] text-ink">
          {armed ? `${buffered}s/${total}s` : `${total}s buffer`}
        </span>

        {armed && res && (
          <>
            <span className="text-[10px] text-secondary">·</span>
            <span className="text-[11px] tracking-[0.08em] text-secondary">{res}</span>
          </>
        )}
        {armed && mbps && (
          <>
            <span className="text-[10px] text-secondary">·</span>
            <span className="text-[11px] tracking-[0.08em] text-secondary">{mbps}</span>
          </>
        )}


        <div className="h-5 w-px bg-inset" />

        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => void handleToggle()}
          aria-disabled={toggling}
          title={
            toggleError ??
            (armed
              ? "Disarm the buffer"
              : `Arm the rolling buffer (${hotkeys?.toggle ?? "Alt+Shift+C"})`)
          }
          className={cn(
            "rounded-md border px-2.5 py-1 text-[10px] font-semibold tracking-[0.14em] transition",
            toggleError
              ? "border-edge-strong bg-active text-danger"
              : armed
                ? "border-edge-strong bg-active text-ink hover:bg-hover"
                : "border-edge-strong bg-active text-healthy hover:bg-hover",
            toggling && "cursor-wait opacity-60",
          )}
        >
          {toggling ? "…" : armed ? "■ STOP" : "▶ ARM"}
        </button>

        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => void handleSave()}
          aria-disabled={!canSave}
          title={
            !armed
              ? "Arm the buffer first"
              : stats?.privacy_active
                ? "Privacy mode: no game is focused, the ring is empty"
                : saveError ?? `Save the last moments (${hotkeys?.save ?? "Alt+C"})`
          }
          className={cn(
            "rounded-md border px-2.5 py-1 text-[10px] font-semibold tracking-[0.14em] transition",
            save === "ok"
              ? "border-edge-strong bg-active text-healthy"
              : save === "err"
                ? "border-edge-strong bg-active text-danger"
                : !canSave || save === "saving" || toggling
                  ? "cursor-not-allowed border-edge-strong bg-inset text-secondary opacity-60"
                  : "border-edge-strong bg-active text-ink hover:bg-hover active:scale-[0.97]",
          )}
        >
          {save === "saving" ? "SAVING…" : save === "ok" ? "✓ SAVED" : save === "err" ? "✕ FAILED" : "⎙ SAVE"}
        </button>
      </div>
    </div>
  );
}
