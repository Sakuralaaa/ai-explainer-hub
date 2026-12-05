import { Film, MessageSquare } from "lucide-react";
import type { Episode } from "../lib/types";
import { PLATFORM_NAMES, episodeChip } from "../lib/labels";
import { formatClock } from "../lib/format";
import { paths } from "../lib/router";
import { Chip } from "../ui/Chip";
import { Thumb } from "../ui/Thumb";

export function EpisodeCard({ ep, showSeries = true }: { ep: Episode; showSeries?: boolean }) {
  const base = episodeChip(ep);
  const posted = (ep.published_platforms || []).map((p) => PLATFORM_NAMES[p] || p);
  const chip = posted.length ? { tone: "blue" as const, label: `已发 ${posted.join("·")}` } : base;
  return (
    <a href={paths.episode(ep)} className="group block cv-auto focus-visible:outline-none">
      <div className="relative aspect-video overflow-hidden rounded-xl bg-[var(--bg-subtle)] ring-1 ring-[var(--border)] transition group-hover:ring-[var(--border-strong)] group-focus-visible:ring-2 group-focus-visible:ring-[var(--accent)]">
        {ep.cover_id ? (
          <Thumb id={ep.cover_id} alt={ep.title} width={480} className="h-full w-full transition duration-300 group-hover:scale-[1.02]" />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--bg-subtle)] to-[var(--bg-app)] text-[var(--text-muted)]">
            <Film className="h-8 w-8 opacity-50" />
          </div>
        )}
        {!!ep.duration_sec && (
          <span className="absolute bottom-2 right-2 rounded-md bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-white">
            {formatClock(ep.duration_sec)}
          </span>
        )}
        {!!ep.open_comment_count && (
          <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] text-white">
            <MessageSquare className="h-3 w-3" />
            {ep.open_comment_count}
          </span>
        )}
      </div>
      <div className="mt-2.5 space-y-1 px-0.5">
        <h3 className="line-clamp-2 text-sm font-medium leading-snug text-[var(--text-primary)]">{ep.title}</h3>
        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <span className="truncate">
            第 {ep.episode_no} 期{showSeries && ep.series_name ? ` · ${ep.series_name}` : ""}
          </span>
          <Chip tone={chip.tone} className="ml-auto shrink-0">
            {chip.label}
          </Chip>
        </div>
      </div>
    </a>
  );
}
