import type { AppSettings, EngineStats } from "../lib/types";
import { Glossary, Row, Toggle } from "./ui";

interface Props {
  settings: AppSettings;
  stats: EngineStats;
  onChange: (patch: Partial<AppSettings>) => void;
}

export default function AudioCapture({ settings, stats, onChange }: Props) {
  const capturing = !stats.privacy_active && (stats.state === "buffering" || stats.state === "flushing");
  const sources = capturing ? stats.audioSources ?? [] : [];
  const outputStatus = stats.privacy_active
    ? "Paused by Privacy Mode"
    : !capturing
      ? "Waiting for the rolling buffer"
      : stats.audio_system
        ? stats.audioSources
          ? "No playback devices reported"
          : "Capturing system audio · device names unavailable"
        : "System audio is not being captured";

  return (
    <section className="rounded-md border border-edge bg-base p-3">
      <h3 className="font-serif text-xl">Audio Capture</h3>
      <p className="mt-1 text-xs text-secondary">
        <Glossary term="WASAPI Loopback">Windows records the sound sent to each captured playback device.</Glossary>{" "}
        includes game, chat, and music playing through these outputs.
      </p>
      <div className="mt-2 text-xs">
        <div className="font-medium">Captured playback devices</div>
        {sources.length > 0 ? (
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {sources.map((source, index) => <li key={index}>{source}</li>)}
          </ul>
        ) : <p className="text-secondary">{outputStatus}</p>}
        <p className="mt-1 text-secondary">
          {capturing && stats.audio_mic
            ? `Microphone: capturing ${stats.audioMicSource ?? "default input"}.`
            : capturing && settings.captureMicrophone
              ? "Microphone: enabled, but unavailable or waiting to open."
              : "Microphone is not being captured."}
        </p>
      </div>
      <Row label="Include system audio">
        <Toggle
          label="Include system audio"
          on={settings.captureSystemAudio}
          onClick={() => onChange({ captureSystemAudio: !settings.captureSystemAudio })}
        />
      </Row>

      <Row label="Include microphone" hint="Adds your voice to the mix.">
        <Toggle
          label="Include microphone"
          on={settings.captureMicrophone}
          onClick={() => onChange({ captureMicrophone: !settings.captureMicrophone })}
        />
      </Row>

      <Row label={`System audio mix · ${settings.gameVolume}%`} hint="Changes the playback level in new footage as you adjust it.">
        <input
          type="range"
          aria-label="System audio mix"
          className="cf-range w-24 sm:w-32"
          min={0}
          max={100}
          step={5}
          value={settings.gameVolume}
          onChange={(e) => onChange({ gameVolume: Number(e.target.value) })}
        />
      </Row>

      <Row label={`Microphone mix · ${settings.micVolume}%`} hint="Changes your voice level in new footage as you adjust it.">
        <input
          type="range"
          aria-label="Microphone mix"
          className="cf-range w-24 sm:w-32"
          min={0}
          max={100}
          step={5}
          value={settings.micVolume}
          onChange={(e) => onChange({ micVolume: Number(e.target.value) })}
        />
      </Row>
    </section>
  );
}
