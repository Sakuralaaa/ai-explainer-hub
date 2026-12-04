import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import { api } from "../lib/api";
import { useLive } from "../lib/live";
import { navigate, paths } from "../lib/router";
import type { Episode, Series } from "../lib/types";
import { useToast } from "../lib/toast";
import { EpisodeCard } from "../components/EpisodeCard";
import { Empty, Skeleton } from "../ui/Card";
import { FilterPill } from "../ui/Chip";
import { Thumb } from "../ui/Thumb";

export function HomePage({ seriesFilter }: { seriesFilter: string }) {
  const toast = useToast();
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  const [series, setSeries] = useState<Series[]>([]);
  const [q, setQ] = useState("");

  async function load() {
    try {
      const [e, s] = await Promise.all([api.listEpisodes(), api.listSeries()]);
      setEpisodes(e.episodes);
      setSeries(s.series);
    } catch (err) {
      toast("error", (err as Error).message);
    }
  }

  useEffect(() => {
    load();
  }, []);
  useLive(() => load());

  const visible = useMemo(() => {
    let list = episodes || [];
    if (seriesFilter) list = list.filter((e) => e.series_id === seriesFilter).sort((a, b) => b.episode_no - a.episode_no);
    const kw = q.trim().toLowerCase();
    if (kw) list = list.filter((e) => e.title.toLowerCase().includes(kw) || e.topic.toLowerCase().includes(kw));
    return list;
  }, [episodes, seriesFilter, q]);

  const waiting = useMemo(
    () => (episodes || []).filter((e) => e.checkpoint_status === "waiting_review" && (!seriesFilter || e.series_id === seriesFilter)),
    [episodes, seriesFilter]
  );
  const current = series.find((s) => s.id === seriesFilter);

  if (!episodes) {
    return (
      <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="aspect-video" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {waiting.length > 0 && (
        <section aria-label="待我确认" className="rounded-2xl bg-amber-500/[0.07] p-4 ring-1 ring-amber-500/20 sm:p-5">
          <h2 className="mb-3 text-sm font-semibold text-amber-800 dark:text-amber-300">待我确认 · {waiting.length}</h2>
          <div className="flex gap-3 overflow-x-auto pb-1">
            {waiting.map((e) => (
              <a
                key={e.id}
                href={paths.episode(e.id)}
                className="flex w-72 shrink-0 items-center gap-3 rounded-xl bg-[var(--bg-surface)] p-2 ring-1 ring-[var(--border)] transition hover:ring-[var(--border-strong)]"
              >
                <div className="aspect-video w-24 shrink-0 overflow-hidden rounded-lg">
                  {e.cover_id ? <Thumb id={e.cover_id} alt="" width={160} className="h-full w-full" /> : <div className="h-full w-full bg-[var(--bg-subtle)]" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{e.title}</div>
                  <div className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                    第 {e.episode_no} 期 · {e.series_name}
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </a>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <FilterPill active={!seriesFilter} onClick={() => navigate(paths.home(), true)} count={episodes.length}>
              全部
            </FilterPill>
            {series.map((s) => (
              <FilterPill key={s.id} active={seriesFilter === s.id} onClick={() => navigate(paths.home(s.id), true)} count={s.episode_count}>
                {s.name}
              </FilterPill>
            ))}
          </div>
          <label className="relative block sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索标题"
              className="h-9 w-full rounded-full bg-[var(--bg-surface)] pl-9 pr-3 text-sm ring-1 ring-[var(--border)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
            />
          </label>
        </div>

        {current && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--text-secondary)]">
            <span className="min-w-0 truncate">{current.description || current.name}</span>
            <a href={paths.series(current.id)} className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)] hover:underline">
              系列素材与风格 <ChevronRight className="h-4 w-4" />
            </a>
          </div>
        )}

        {visible.length === 0 ? (
          <Empty>{q ? "没有找到匹配的视频" : "这里还没有视频。助手开始做第一期后会出现在这里。"}</Empty>
        ) : (
          <div className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4">
            {visible.map((e) => (
              <EpisodeCard key={e.id} ep={e} showSeries={!seriesFilter} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
