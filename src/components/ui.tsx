import { useId, type ReactNode } from "react";
import { cn } from "../utils/cn";

/** One labelled settings row: label + hint on the left, control on the right. */
export function Row({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-edge py-3 last:border-0">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-ink">{label}</div>
        {hint && <div className="mt-0.5 text-[11px] leading-relaxed [overflow-wrap:anywhere] text-secondary">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function Toggle({ on, onClick, label }: { on: boolean; onClick: () => void; label?: string }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      aria-label={label}
      className={cn(
        "relative h-6 w-11 rounded-full border transition",
        on ? "border-edge-strong bg-active" : "border-edge bg-inset",
      )}
    >
      <span
        className={cn(
          "absolute top-1/2 h-4 w-4 -translate-y-1/2 rounded-full transition-all",
          on ? "left-6 bg-primary" : "left-1 bg-edge-strong",
        )}
      />
    </button>
  );
}

export function Glossary({ term, children, placement = "below" }: {
  term: string;
  children: ReactNode;
  placement?: "above" | "below";
}) {
  const tooltipId = useId();
  return (
    <span className="glossary relative inline-block" tabIndex={0} aria-describedby={tooltipId}>
      {term}
      <span
        id={tooltipId}
        role="tooltip"
        className={cn(
          "absolute left-0 z-30 hidden w-48 max-w-[70vw] whitespace-normal rounded-md border border-edge-strong bg-base p-2 font-sans text-xs leading-normal font-normal tracking-normal text-ink",
          placement === "above" ? "bottom-full" : "top-full",
        )}
      >
        {children}
      </span>
    </span>
  );
}
