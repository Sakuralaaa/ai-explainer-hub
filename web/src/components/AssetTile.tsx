import { Check, FileText, Film, Music, Pause, Play, X } from "lucide-react";
import type { AssetGroup } from "../lib/types";
import { displayName, previewKind } from "../lib/assets";
import { toggleAudio, usePlayingAudio } from "../lib/audio";
import { REVIEW_TEXT, REVIEW_TONE } from "../lib/labels";
import { Chip } from "../ui/Chip";
import { Thumb } from "../ui/Thumb";

export function AssetTile({
  group,
  name,
  subtitle,
  reviewable,
  onOpen,
  onQuickReview,
  checker,
}: {
  group: AssetGroup;
  name?: string;
  subtitle?: string;
  reviewable?: boolean;
  onOpen: () => void;
  onQuickReview?: (status: "approved" | "rejected") => void;
  checker?: boolean;
}) {
  const a = group.active;
  const kind = previewKind(a);
  const playing = usePlayingAudio();
  const isPlaying = playing === a.id;
  const label = name ?? displayName(a);

  return (
    <div className="group cv-auto">
      <div className="relative aspect-video overflow-hidden rounded-xl ring-1 ring-[var(--border)] transition hover:ring-[var(--border-strong)]">
        <button type="button" onClick={onOpen} className="absolute inset-0 h-full w-full cursor-zoom-in" aria-label={`查看 ${label}`}>
          {kind === "image" ? (
            <Thumb id={a.id} alt={label} width={320} fit="contain" checker={checker} className="h-full w-full" />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-muted)]">
              {kind === "video" && <Film className="h-7 w-7" />}
              {kind === "audio" && <Music className="h-7 w-7" />}
              {(kind === "text" || kind === "file") && <FileText className="h-7 w-7" />}
            </div>
          )}
        </button>

        {kind === "audio" && (
          <button
            type="button"
            onClick={() => toggleAudio(a.id)}
            aria-label={isPlaying ? "暂停" : "播放"}
            className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow cursor-pointer"
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
          </button>
        )}

        {group.versions.length > 1 && (
          <span className="pointer-events-none absolute left-1.5 top-1.5 rounded-md bg-black/60 px-1.5 text-[10px] leading-5 text-white">
            第 {a.version} 版
          </span>
        )}

        {reviewable && onQuickReview && (
          <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
            <button
              type="button"
              aria-label="通过"
              title="通过"
              onClick={() => onQuickReview("approved")}
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/90 text-emerald-600 shadow hover:bg-white cursor-pointer"
            >
              <Check className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label="打回"
              title="打回"
              onClick={() => onQuickReview("rejected")}
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/90 text-rose-600 shadow hover:bg-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
      <div className="mt-1.5 flex items-start gap-2 px-0.5">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-[var(--text-primary)]">{label}</div>
          {subtitle && <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--text-muted)]">{subtitle}</div>}
        </div>
        {reviewable && a.review_status !== "pending" && (
          <Chip tone={REVIEW_TONE[a.review_status]} className="shrink-0">
            {REVIEW_TEXT[a.review_status]}
          </Chip>
        )}
      </div>
    </div>
  );
}
