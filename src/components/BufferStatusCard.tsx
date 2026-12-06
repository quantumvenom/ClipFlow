import { useEffect, useMemo, useRef } from "react";
import AudioCapture from "./AudioCapture";
import { Glossary } from "./ui";
import type { AppSettings, EngineStats } from "../lib/types";
import { VENDOR_LABEL } from "../lib/types";
import { formatBytes, formatDuration } from "../lib/format";
import { cn } from "../utils/cn";

interface Props {
  stats: EngineStats;
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  busy?: boolean;
  /** Adaptive capture (ECO) status, when active. */
  eco?: { active: boolean; reason: "battery" | "ram" | "off" } | null;
  onToggle: () => void;
  onSave: () => void;
}

const STATE_META: Record<
  EngineStats["state"],
  { label: string; tone: string; dot: string }
> = {
  idle: { label: "Buffer disarmed", tone: "text-secondary", dot: "bg-edge-strong" },
  starting: { label: "Starting capture", tone: "text-ink", dot: "bg-active" },
  buffering: { label: "Recording to buffer", tone: "text-healthy", dot: "bg-healthy" },
  flushing: { label: "Saving clip", tone: "text-warning", dot: "bg-warning" },
  recovering: { label: "Recovering capture", tone: "text-warning", dot: "bg-warning" },
  error: { label: "Capture error", tone: "text-danger", dot: "bg-danger" },
};

/** Rolling sparkline of per-frame encode cost. */
function EncodeSparkline({ value, accent }: { value: number; accent: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const history = useRef<number[]>([]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    history.current.push(value);
    if (history.current.length > 72) history.current.shift();

    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const data = history.current;
    const max = Math.max(2.5, ...data) * 1.15;
    ctx.beginPath();
    data.forEach((v, i) => {
      const x = (i / Math.max(data.length - 1, 1)) * w;
      const y = h - (v / max) * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

  }, [value, accent]);

  return <canvas ref={ref} className="h-10 w-full" />;
}

function Metric({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
}) {
  return (
    <div className="rounded-md border border-edge bg-inset px-3 py-2.5">
      <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-secondary">
        {label}
      </div>
      <div
        className="mt-1 font-mono text-lg leading-none font-semibold"
        style={{ color: accent ?? "var(--color-ink)" }}
      >
        {value}
      </div>
      {sub && <div className="mt-1 font-mono text-[10px] text-secondary">{sub}</div>}
    </div>
  );
}

export default function BufferStatusCard({ stats, settings, onChange, busy, eco, onToggle, onSave }: Props) {
  const meta = STATE_META[stats.state];
  const { hotkeySave, hotkeyToggle, outputDir } = settings;
  const accent = "#62676d";
  const armed = stats.state === "buffering" || stats.state === "flushing";

  const fill = useMemo(
    () => Math.min(1, stats.buffered_seconds / Math.max(stats.buffer_seconds, 1)),
    [stats.buffered_seconds, stats.buffer_seconds],
  );

  const radius = 62;
  const circumference = 2 * Math.PI * radius;

  return (
    <section className="panel relative rounded-md p-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "h-2.5 w-2.5 rounded-full",
              meta.dot,
            )}
          />
          <div>
            <div
              className={cn(
                "font-serif text-2xl leading-none",
                meta.tone,
              )}
            >
              {meta.label}
            </div>
            {stats.privacy_active ? (
              <div className="mt-0.5 font-mono text-[11px] text-warning">
                Privacy paused · Focus a game to resume capture
              </div>
            ) : (
              <div className="mt-0.5 font-mono text-[11px] text-secondary">
                {stats.width || 0}×{stats.height || 0} · {stats.target_fps} fps target ·{" "}
                {stats.capture_fps.toFixed(0)} fps actual
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {eco?.active && (
            <span
              title="Adaptive capture: the buffer is shrunk while the machine is under pressure"
              className="rounded-md border border-edge-strong bg-active px-2.5 py-1.5 font-mono text-[10px] font-semibold tracking-[0.14em] text-warning"
            >
              Reduced capture · {eco.reason === "battery" ? "Battery" : "Low memory"}
            </span>
          )}
          <button
            onClick={onToggle}
            disabled={busy}
            className={cn(
              "no-drag rounded-md border px-3.5 py-2 font-mono text-[11px] font-semibold tracking-[0.14em] transition",
              "border-edge-strong bg-inset text-ink hover:bg-hover",
              busy && "cursor-wait opacity-60",
            )}
          >
            {armed ? "Disarm buffer" : "Arm buffer"} <kbd className="ml-1">{hotkeyToggle}</kbd>
          </button>
          <button
            onClick={onSave}
            disabled={!armed || busy || stats.privacy_active}
            className={cn(
              "no-drag rounded-md border border-primary bg-primary px-3.5 py-2 text-xs font-semibold text-primary-text transition hover:bg-ink",
              (!armed || busy || stats.privacy_active) && "cursor-not-allowed opacity-40",
            )}
          >
            Save clip <kbd className="ml-1">{hotkeySave}</kbd>
          </button>
        </div>
      </header>

      <div className="mt-5 grid gap-5 lg:grid-cols-[168px_1fr]">
        {/* Rolling buffer dial */}
        <div className="relative mx-auto grid h-[168px] w-[168px] place-items-center">
          <svg className="absolute inset-0 -rotate-90" viewBox="0 0 160 160">
            <circle
              cx="80"
              cy="80"
              r={radius}
              fill="none"
              stroke="var(--color-edge-strong)"
              strokeWidth="9"
            />
            <circle
              cx="80"
              cy="80"
              r={radius}
              fill="none"
              stroke="var(--color-healthy)"
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - fill)}
              style={{ transition: "stroke-dashoffset 220ms linear" }}
            />
          </svg>
          <div className="text-center">
            <div className="font-mono text-3xl font-bold text-ink">
              {formatDuration(stats.buffered_seconds)}
            </div>
            <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.2em] text-secondary">
              of {stats.buffer_seconds}s
            </div>
            <div className="mt-2 font-mono text-[10px] text-secondary">
              <Glossary term="Rolling Buffer">Keeps the most recent footage in memory until you save a clip.</Glossary>
              <div>{formatBytes(stats.ring_bytes)} in RAM</div>
            </div>
          </div>
        </div>

        {/* Telemetry */}
        <div className="space-y-3">
          <div className="rounded-md border border-edge bg-inset p-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: accent }}
                />
                <span
                  className="font-mono text-xs font-semibold tracking-[0.14em]"
                  style={{ color: accent }}
                >
                  {stats.encoder.vendor === "nvenc" || stats.encoder.vendor === "amd-amf" ? (
                    <Glossary term={VENDOR_LABEL[stats.encoder.vendor]}>Dedicated GPU hardware that compresses the video during capture.</Glossary>
                  ) : VENDOR_LABEL[stats.encoder.vendor]}
                </span>
                <span className="rounded border border-edge px-1.5 py-0.5 font-mono text-[9px] tracking-widest text-secondary">
                  {stats.encoder.hardware ? "GPU" : "CPU"} · {stats.encoder.codec}
                </span>
              </div>
              <span className="font-mono text-[10px] text-secondary">
                {stats.encoder.adapter_name}
              </span>
            </div>
            <div className="mt-2 truncate font-mono text-[10px] text-secondary">
              {stats.encoder.friendly_name}
            </div>
            <EncodeSparkline value={stats.encode_ms_avg} accent={accent} />
            <div className="flex items-center justify-between font-mono text-[10px] text-secondary">
              <span>encode cost / frame</span>
              <span style={{ color: accent }}>{stats.encode_ms_avg.toFixed(2)} ms</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Metric
              label="RAM"
              value={formatBytes(stats.process_rss_bytes, 0)}
              sub={stats.state === "idle" ? "idle footprint" : "engine + ring"}
              accent="var(--color-ink)"
            />
            <Metric
              label="GPU submit"
              value={`${stats.gpu_submit_ms_avg.toFixed(2)} ms`}
              sub="DXGI acquire→blt"
              accent="var(--color-secondary)"
            />
            <Metric
              label="Dropped"
              value={String(stats.dropped_frames)}
              sub={`${stats.device_resets} device reset${stats.device_resets === 1 ? "" : "s"}`}
              accent={stats.dropped_frames > 0 ? "var(--color-warning)" : "var(--color-ink)"}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
            <span className="rounded-full border border-edge bg-inset px-2.5 py-1 tracking-[0.12em] text-secondary">
              A/V DRIFT {stats.audio_drift_ms.toFixed(2)} MS
            </span>
            <span className="rounded-full border border-edge bg-inset px-2.5 py-1 tracking-[0.12em] text-secondary">
              UPTIME {formatDuration(stats.uptime_seconds)}
            </span>
          </div>
        </div>
      </div>

      <p className="my-4 text-xs text-secondary">Save folder <span className="ml-1 font-mono break-all text-ink">{outputDir || "Windows default clips folder"}</span></p>
      <AudioCapture settings={settings} stats={stats} onChange={onChange} />

      {stats.last_error && (
        <div className="mt-4 rounded-md border border-edge-strong bg-active px-3 py-2 font-mono text-[11px] text-danger">
          {stats.last_error}
        </div>
      )}
    </section>
  );
}
