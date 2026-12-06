import { clipflow } from "../lib/bridge";
import { cn } from "../utils/cn";

interface Props {
  armed: boolean;
  native: boolean;
  version: string;
}

export default function TitleBar({ armed, native, version }: Props) {
  return (
    <header
      className="drag-region flex h-11 shrink-0 items-center justify-between border-b border-edge bg-sidebar px-3"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest(".no-drag")) return;
        void clipflow.startDragging();
      }}
    >
      <div className="flex items-center gap-3">
        <div className="grid h-6 w-6 place-items-center rounded-md bg-active">
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-ink" fill="currentColor">
            <path d="M8 5v14l11-7z" />
          </svg>
        </div>
        <span className="font-mono text-[12px] font-semibold tracking-[0.26em] text-ink">
          CLIPFLOW
        </span>
        <span className="font-mono text-[10px] tracking-[0.14em] text-secondary">
          v{version}
        </span>
        <span
          className={cn(
            "rounded-full border px-2 py-0.5 font-mono text-[9px] tracking-[0.16em]",
            armed
              ? "border-edge-strong bg-active text-healthy"
              : "border-edge bg-inset text-secondary",
          )}
        >
          {armed ? "● BUFFER LIVE" : "○ IDLE"}
        </span>
        {!native && (
          <span className="rounded-full border border-edge-strong bg-active px-2 py-0.5 font-mono text-[9px] tracking-[0.16em] text-warning">
            WEB PREVIEW — SIMULATED ENGINE
          </span>
        )}
      </div>

      <div className="no-drag flex items-center gap-1">
        <button
          onClick={() => void clipflow.minimize()}
          className="grid h-7 w-8 place-items-center rounded text-secondary transition hover:bg-hover hover:text-ink"
          title="Minimize"
        >
          –
        </button>
        <button
          onClick={() => void clipflow.toggleMaximize()}
          className="grid h-7 w-8 place-items-center rounded text-secondary transition hover:bg-hover hover:text-ink"
          title="Maximize"
        >
          ▢
        </button>
        <button
          onClick={() => void clipflow.hideToTray()}
          className="grid h-7 w-8 place-items-center rounded text-secondary transition hover:bg-hover hover:text-ink"
          title="Hide to tray (buffer keeps running)"
        >
          ✕
        </button>
        <button
          onClick={() => void clipflow.quit()}
          className="grid h-7 w-8 place-items-center rounded text-danger transition hover:bg-hover hover:text-danger"
          title="Quit ClipFlow completely"
        >
          ⏻
        </button>
      </div>
    </header>
  );
}
