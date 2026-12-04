import type { ReactNode } from "react";
import type { Tone } from "../lib/labels";

const TONES: Record<Tone, string> = {
  neutral: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  green: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  red: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  blue: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
};

export function Chip({ tone = "neutral", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-5 ${TONES[tone]} ${className}`}>
      {children}
    </span>
  );
}

/** Selectable pill used for filters. */
export function FilterPill({
  active,
  onClick,
  children,
  count,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  count?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors cursor-pointer ${
        active
          ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
          : "bg-[var(--bg-surface)] text-[var(--text-secondary)] ring-1 ring-[var(--border)] hover:text-[var(--text-primary)]"
      }`}
    >
      {children}
      {count !== undefined && <span className={active ? "opacity-70" : "text-[var(--text-muted)]"}>{count}</span>}
    </button>
  );
}
