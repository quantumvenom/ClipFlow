import { useEffect, useRef, useState } from "react";
import { clipflow } from "../lib/bridge";
import type {
  AppSettings,
  EngineStats,
  MonitorInfo,
  PowerState,
  UpdateProgress,
} from "../lib/types";
import { formatBytes } from "../lib/format";
import { cn } from "../utils/cn";
import { Glossary, Row, Toggle } from "./ui";
import AudioCapture from "./AudioCapture";

interface Props {
  settings: AppSettings;
  stats: EngineStats;
  monitors: MonitorInfo[];
  version: string;
  /** Live battery/RAM snapshot for the ECO telemetry row (null = not read yet). */
  power?: PowerState | null;
  onChange: (patch: Partial<AppSettings>) => void;
  onRestartEngine: () => void;
  onOpenFolder: () => void;
  onChooseFolder: () => void;
  updateProgress?: UpdateProgress | null;
  onCheckForUpdates: () => void;
  onSimulateDeviceLoss: () => void;
  native: boolean;
}

const BUFFER_PRESETS = [15, 30, 60, 120, 300];
const FPS_PRESETS = [30, 60, 120, 144];
const CLEANUP_PRESETS = [
  { days: 0, label: "OFF" },
  { days: 7, label: "7 D" },
  { days: 14, label: "14 D" },
  { days: 30, label: "30 D" },
  { days: 60, label: "60 D" },
];

/**
 * Turns a raw keydown into a global-shortcut accelerator string, or null when
 * the combo is not a valid global hotkey (no modifier, or a modifier key alone).
 */
function acceleratorFromEvent(e: KeyboardEvent): string | null {
  if (e.key === "Escape") return "__cancel__";
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Win");

  const key = e.key;
  if (["Control", "Alt", "Shift", "Meta", "CapsLock", "Tab"].includes(key)) return null;

  let token: string | null = null;
  if (/^[a-z0-9]$/i.test(key)) token = key.toUpperCase();
  else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) token = key.toUpperCase();
  else if (key === " ") token = "Space";
  else return null; // arrows/media keys are allowed only as bare keys → rejected below

  if (mods.length === 0) return null; // Windows reserves bare keys for typing
  return [...mods, token].join("+");
}

/** Click-to-record hotkey badge. */
function HotkeyRecorder({
  value,
  recording,
  onStart,
}: {
  value: string;
  recording: boolean;
  onStart: () => void;
}) {
  const ref = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!recording) return;
    ref.current?.focus();
  }, [recording]);
  return (
    <button
      ref={ref}
      onClick={onStart}
      disabled={recording}
      title="Click, then press the new key combination"
      className={cn(
        "relative rounded-md border px-3 py-1.5 font-mono text-[12px] tracking-[0.14em] transition",
        recording
          ? "animate-pulse border-edge-strong bg-active text-healthy"
          : "border-edge-strong bg-active text-ink hover:border-edge-strong hover:bg-hover",
      )}
    >
      {recording ? (
        <>
          <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-healthy align-middle" />
          PRESS KEYS…
        </>
      ) : (
        <>{value.toUpperCase()}</>
      )}
    </button>
  );
}

export default function SettingsPanel({
  settings,
  stats,
  monitors,
  version,
  power,
  onChange,
  onRestartEngine,
  onOpenFolder,
  onChooseFolder,
  updateProgress,
  onCheckForUpdates,
  onSimulateDeviceLoss,
  native,
}: Props) {
  const [bitrate, setBitrate] = useState(settings.bitrateKbps);
  const [recording, setRecording] = useState<"save" | "toggle" | null>(null);

  useEffect(() => setBitrate(settings.bitrateKbps), [settings.bitrateKbps]);

  // Global key capture while a hotkey badge is in "record" mode.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const accel = acceleratorFromEvent(e);
      if (accel === "__cancel__") {
        setRecording(null);
        return;
      }
      if (!accel) return;
      const patch = recording === "save" ? { hotkeySave: accel } : { hotkeyToggle: accel };
      onChange(patch);
      setRecording(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, onChange]);

  const projectedRam =
    (settings.bufferSeconds * settings.bitrateKbps * 1000) / 8 * 1.6;

  return (
    <div className="space-y-4">
      <section className="panel rounded-md p-4">
        <h3 className="font-serif text-xl text-ink">
          CAPTURE ENGINE
        </h3>

        <Row label={<Glossary term="Rolling Buffer">Keeps the most recent footage in memory until you save a clip.</Glossary>} hint="How much history lives in RAM at all times.">
          <div className="flex gap-1.5">
            {BUFFER_PRESETS.map((s) => (
              <button
                key={s}
                onClick={() => onChange({ bufferSeconds: s })}
                className={cn(
                  "rounded-md border px-2.5 py-1 font-mono text-[11px] transition",
                  settings.bufferSeconds === s
                    ? "border-edge-strong bg-active text-ink"
                    : "border-edge text-secondary hover:border-edge-strong hover:text-ink",
                )}
              >
                {s >= 60 ? `${s / 60}m` : `${s}s`}
              </button>
            ))}
          </div>
        </Row>

        <Row label="Target frame rate" hint="Capture is frame-paced with sub-millisecond jitter.">
          <div className="flex gap-1.5">
            {FPS_PRESETS.map((f) => (
              <button
                key={f}
                onClick={() => onChange({ targetFps: f })}
                className={cn(
                  "rounded-md border px-2.5 py-1 font-mono text-[11px] transition",
                  settings.targetFps === f
                    ? "border-edge-strong bg-active text-healthy"
                    : "border-edge text-secondary hover:border-edge-strong hover:text-ink",
                )}
              >
                {f}
              </button>
            ))}
          </div>
        </Row>

        <Row
          label={<Glossary term="H.264 / HEVC">H.264 plays on more devices. HEVC can use less space at similar quality.</Glossary>}
          hint="HEVC (H.265) roughly halves file size. Applies after APPLY & RESTART ENGINE."
        >
          <div className="flex gap-1.5">
            {(["h264", "hevc"] as const).map((c) => (
              <button
                key={c}
                onClick={() => onChange({ codec: c })}
                className={cn(
                  "rounded-md border px-2.5 py-1 font-mono text-[11px] transition",
                  settings.codec === c
                    ? "border-edge-strong bg-active text-ink"
                    : "border-edge text-secondary hover:border-edge-strong hover:text-ink",
                )}
              >
                {c === "h264" ? "H.264" : "HEVC"}
              </button>
            ))}
          </div>
        </Row>

        <Row
          label={<><Glossary term="Bitrate">Video data used per second. Higher values can retain more detail and use more space.</Glossary> · {(bitrate / 1000).toFixed(0)} Mb/s</>}
          hint={`Projected buffer ceiling ≈ ${formatBytes(projectedRam)} of RAM.`}
        >
          <input
            type="range"
            className="cf-range w-48"
            min={3000}
            max={60000}
            step={1000}
            value={bitrate}
            onChange={(e) => setBitrate(Number(e.target.value))}
            onPointerUp={() => onChange({ bitrateKbps: bitrate })}
            onKeyUp={() => onChange({ bitrateKbps: bitrate })}
          />
        </Row>

        <Row label="Source display" hint="DXGI Desktop Duplication output.">
          <select
            value={settings.monitorIndex}
            onChange={(e) => onChange({ monitorIndex: Number(e.target.value) })}
            className="rounded-md border border-edge bg-inset px-2.5 py-1.5 font-mono text-[11px] text-ink outline-none focus:border-edge-strong"
          >
            {monitors.map((m) => (
              <option key={m.index} value={m.index} className="bg-inset">
                {m.name} · {m.width}×{m.height}
                {m.primary ? " (primary)" : ""}
              </option>
            ))}
          </select>
        </Row>

        <AudioCapture settings={settings} stats={stats} onChange={onChange} />

        <div className="mt-3 flex flex-wrap gap-2">
          <button
            onClick={onRestartEngine}
            className="rounded-md border border-edge-strong bg-active px-3 py-1.5 font-mono text-[11px] tracking-[0.14em] text-ink transition hover:bg-hover"
          >
            APPLY & RESTART ENGINE
          </button>
          <button
            onClick={onSimulateDeviceLoss}
            className="rounded-md border border-edge-strong bg-active px-3 py-1.5 font-mono text-[11px] tracking-[0.14em] text-warning transition hover:bg-hover"
          >
            TEST DEVICE-LOSS RECOVERY
          </button>
        </div>
      </section>

      <section className="panel rounded-md p-4">
        <h3 className="font-serif text-xl text-ink">
          ADAPTIVE CAPTURE (ECO)
        </h3>

        <Row
          label="ECO mode"
          hint="On battery or low RAM the rolling buffer shrinks to 30 s live (and fps caps at 30 on the next engine start) — ClipFlow steps out of the way when the machine is under pressure, then restores itself automatically."
        >
          <Toggle
            on={settings.adaptiveEco}
            onClick={() => onChange({ adaptiveEco: !settings.adaptiveEco })}
          />
        </Row>

        {settings.adaptiveEco && (
          <>
            <Row
              label={`Battery trigger — ≤ ${settings.ecoBatteryThresholdPct}%`}
              hint="While on battery, ECO activates when the remaining charge drops to this level."
            >
              <input
                type="range"
                className="cf-range w-48"
                min={5}
                max={100}
                step={5}
                value={settings.ecoBatteryThresholdPct}
                onChange={(e) =>
                  onChange({ ecoBatteryThresholdPct: Number(e.target.value) })
                }
              />
            </Row>
            <Row
              label={`RAM trigger — < ${settings.ecoRamFreeGbs} GiB free`}
              hint="ECO activates when available physical memory drops below this threshold."
            >
              <input
                type="range"
                className="cf-range w-48"
                min={1}
                max={16}
                step={1}
                value={settings.ecoRamFreeGbs}
                onChange={(e) => onChange({ ecoRamFreeGbs: Number(e.target.value) })}
              />
            </Row>

            {/* Live telemetry so the panel always shows what the machine is
                actually doing (battery/AC + free RAM), even while ECO is off. */}
            <div className="mt-2 rounded-md border border-edge bg-inset px-3 py-2.5">
              <div className="flex items-center justify-between font-mono text-[10px] tracking-[0.14em]">
                <span className="text-secondary">LIVE TELEMETRY</span>
                {power ? (
                  <span className={cn("font-semibold", power.onBattery ? "text-warning" : "text-healthy")}>
                    {power.onBattery ? `🔋 BATTERY ${power.batteryPercent}%` : "🔌 AC POWER"}
                  </span>
                ) : (
                  <span className="animate-pulse text-secondary">READING…</span>
                )}
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-ink">
                {power
                  ? `${formatBytes(power.availableRamBytes)} free of ${formatBytes(power.totalRamBytes)}`
                  : "—"}
              </div>
            </div>
          </>
        )}
      </section>

      <section className="panel rounded-md p-4">
        <h3 className="font-serif text-xl text-ink">
          WORKFLOW
        </h3>

        <Row label="Save hotkey" hint="Click the badge and press the new combo. Must include a modifier; works inside full-screen games.">
          <HotkeyRecorder
            value={settings.hotkeySave}
            recording={recording === "save"}
            onStart={() => setRecording("save")}
          />
        </Row>

        <Row label="Arm / disarm hotkey" hint="Click the badge and press the new combo.">
          <HotkeyRecorder
            value={settings.hotkeyToggle}
            recording={recording === "toggle"}
            onStart={() => setRecording("toggle")}
          />
        </Row>

        <Row label="Open trimmer after save" hint="Floating quick-trim modal pops up instantly.">
          <Toggle
            on={settings.openTrimmerAfterSave}
            onClick={() => onChange({ openTrimmerAfterSave: !settings.openTrimmerAfterSave })}
          />
        </Row>

        <Row label="Close to tray" hint="The buffer keeps rolling while the window is hidden.">
          <Toggle
            on={settings.minimizeToTray}
            onClick={() => onChange({ minimizeToTray: !settings.minimizeToTray })}
          />
        </Row>

        <Row label="Arm buffer at launch">
          <Toggle
            on={settings.autostartBuffer}
            onClick={() => onChange({ autostartBuffer: !settings.autostartBuffer })}
          />
        </Row>

        <Row label="Play sound on save" hint="A short shutter blip confirms Alt+C — no audio files, generated locally.">
          <Toggle
            on={settings.playSaveSound}
            onClick={() => onChange({ playSaveSound: !settings.playSaveSound })}
          />
        </Row>

        <Row label="Pin window on top" hint="Keeps the deck visible over full-screen games.">
          <Toggle
            on={settings.alwaysOnTop}
            onClick={() => onChange({ alwaysOnTop: !settings.alwaysOnTop })}
          />
        </Row>

        <Row label="Organize clips by game" hint="Saves clips into Videos/ClipFlow/<game>/ subfolders and tags them with the game in focus.">
          <Toggle
            on={settings.organizeByGame}
            onClick={() => onChange({ organizeByGame: !settings.organizeByGame })}
          />
        </Row>

        <Row label="Auto-save when a game closes" hint="When the focused game leaves the foreground, the last 30 s are saved automatically and tagged with that game.">
          <Toggle
            on={settings.autosaveOnGameExit}
            onClick={() => onChange({ autosaveOnGameExit: !settings.autosaveOnGameExit })}
          />
        </Row>

        <Row label="Overlay HUD" hint="A small always-on-top indicator (● REC) appears while the buffer is armed. Click-through, never steals focus.">
          <Toggle
            on={settings.hudEnabled}
            onClick={() => onChange({ hudEnabled: !settings.hudEnabled })}
          />
        </Row>

        <Row label={<Glossary term="Privacy Mode">Pauses capture when a game is out of focus.</Glossary>} hint="Pauses capture whenever the desktop or ClipFlow is focused, so the buffer only ever holds gameplay. Works with the game in the foreground (elevated games included).">
          <Toggle
            on={settings.privacyPauseWhenUnfocused}
            onClick={() => onChange({ privacyPauseWhenUnfocused: !settings.privacyPauseWhenUnfocused })}
          />
        </Row>

        <Row label="Launch at startup" hint="Starts ClipFlow hidden to tray when you sign in to Windows.">
          <Toggle
            on={settings.launchAtStartup}
            onClick={() => onChange({ launchAtStartup: !settings.launchAtStartup })}
          />
        </Row>

        <Row label="Auto cleanup" hint="Deletes clips older than the chosen age at every launch to keep the folder tidy.">
          <div className="flex gap-1.5">
            {CLEANUP_PRESETS.map((p) => (
              <button
                key={p.days}
                onClick={() => onChange({ autoCleanupDays: p.days })}
                className={cn(
                  "rounded-md border px-2.5 py-1 font-mono text-[11px] transition",
                  settings.autoCleanupDays === p.days
                    ? "border-edge-strong bg-active text-healthy"
                    : "border-edge text-secondary hover:border-edge-strong hover:text-ink",
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
        </Row>

        <Row label="Output folder" hint={settings.outputDir || "Windows default clips folder"}>
          <div className="flex gap-1.5">
            <button
              onClick={onOpenFolder}
              className="rounded-md border border-edge px-3 py-1.5 font-mono text-[11px] tracking-[0.14em] text-ink transition hover:border-edge-strong hover:text-ink"
            >
              OPEN
            </button>
            <button
              onClick={onChooseFolder}
              className="rounded-md border border-edge-strong bg-active px-3 py-1.5 font-mono text-[11px] tracking-[0.14em] text-ink transition hover:bg-hover"
            >
              CHANGE
            </button>
          </div>
        </Row>

        <Row label="Exit application" hint="Completely stops the GPU buffer and exits process.">
          <button
            onClick={() => void clipflow.quit()}
            className="rounded-md border border-edge-strong bg-active px-3 py-1.5 font-mono text-[11px] tracking-[0.14em] text-danger transition hover:bg-hover"
          >
            QUIT CLIPFLOW
          </button>
        </Row>
      </section>

      <section className="panel rounded-md p-4">
        <h3 className="font-serif text-xl text-ink">
          ABOUT & UPDATES
        </h3>

        <Row label="Version" hint="Built on Rust + Tauri v2 — single portable binary.">
          <span className="rounded-md border border-edge bg-inset px-3 py-1.5 font-mono text-[12px] tracking-[0.14em] text-ink">
            v{version}
          </span>
        </Row>

        <Row label="Check for updates" hint="Fetches the newest GitHub release and installs it automatically — signed updates, still no background updater.">
          <button
            onClick={onCheckForUpdates}
            className="rounded-md border border-edge-strong bg-active px-3 py-1.5 font-mono text-[11px] tracking-[0.14em] text-ink transition hover:bg-hover"
          >
            CHECK UPDATE
          </button>
        </Row>

        {updateProgress && (
          <div className="mt-3 space-y-1.5 rounded-md border border-edge-strong bg-active px-3 py-2">
            <div className="flex items-center justify-between font-mono text-[10px] tracking-[0.14em] text-ink">
              <span>
                {updateProgress.phase === "DOWNLOADING" ? "DOWNLOADING UPDATE" : updateProgress.phase}
              </span>
              {updateProgress.total > 0 && (
                <span>
                  {formatBytes(updateProgress.downloaded)} / {formatBytes(updateProgress.total)}
                </span>
              )}
            </div>
            {updateProgress.total > 0 && (
              <div className="h-1 overflow-hidden rounded-full bg-inset">
                <div
                  className="h-full bg-secondary transition-all duration-200"
                  style={{
                    width: `${Math.min(100, (updateProgress.downloaded / updateProgress.total) * 100)}%`,
                  }}
                />
              </div>
            )}
          </div>
        )}

        <div className="mt-1 grid grid-cols-2 gap-2 font-mono text-[10px] text-secondary">
          <div className="rounded-md border border-edge bg-inset px-3 py-2">
            <div className="tracking-[0.16em] text-secondary">RUNTIME</div>
            <div className="mt-1 text-ink">
              {native ? "Tauri v2 · Rust · WebView2" : "Browser preview"}
            </div>
          </div>
          <div className="rounded-md border border-edge bg-inset px-3 py-2">
            <div className="tracking-[0.16em] text-secondary">PROCESS RSS</div>
            <div className="mt-1 text-ink">{formatBytes(stats.process_rss_bytes)}</div>
          </div>
        </div>
      </section>

      <section className="panel rounded-md p-4">
        <h3 className="font-serif text-xl text-ink">
          PRIVACY & FOOTPRINT
        </h3>
        <ul className="mt-3 space-y-2 text-[12px] leading-relaxed text-secondary">
          <li className="flex gap-2">
            <span className="text-healthy">✓</span> No account, no login, no cloud upload.
          </li>
          <li className="flex gap-2">
            <span className="text-healthy">✓</span> Zero telemetry — the process never opens
            an outbound socket.
          </li>
          <li className="flex gap-2">
            <span className="text-healthy">✓</span> No background updater service or
            scheduled task.
          </li>
          <li className="flex gap-2">
            <span className="text-healthy">✓</span> Single portable executable; settings live
            in one JSON file.
          </li>
        </ul>
        <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-[10px] text-secondary">
          <div className="rounded-md border border-edge bg-inset px-3 py-2">
            <div className="tracking-[0.16em] text-secondary">RUNTIME</div>
            <div className="mt-1 text-ink">
              {native ? "Tauri v2 · Rust · WebView2" : "Browser preview"}
            </div>
          </div>
          <div className="rounded-md border border-edge bg-inset px-3 py-2">
            <div className="tracking-[0.16em] text-secondary">PROCESS RSS</div>
            <div className="mt-1 text-ink">{formatBytes(stats.process_rss_bytes)}</div>
          </div>
        </div>
      </section>
    </div>
  );
}
