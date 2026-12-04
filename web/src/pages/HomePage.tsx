import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Clapperboard, Plus } from "lucide-react";
import { api } from "../lib/api";
import { useLive } from "../lib/live";
import { navigate, paths } from "../lib/router";
import { timeAgo } from "../lib/format";
import type { Episode, Series } from "../lib/types";
import { useToast } from "../lib/toast";
import { Empty, Skeleton } from "../ui/Card";
import { Thumb } from "../ui/Thumb";
import { Button } from "../ui/Button";
import { ProjectFormModal } from "../components/ManageDialogs";

interface ProjectCardData {
  series: Series;
  coverId: string | null;
  count: number;
  waiting: number;
  latest: Episode | null;
}

function ProjectCard({ p }: { p: ProjectCardData }) {
  const { series: s } = p;
  return (
    <a href={paths.series(s.id)} className="group block cv-auto focus-visible:outline-none">
      <div className="relative aspect-video overflow-hidden rounded-2xl bg-[var(--bg-subtle)] ring-1 ring-[var(--border)] transition group-hover:ring-[var(--border-strong)] group-focus-visible:ring-2 group-focus-visible:ring-[var(--accent)]">
        {p.coverId ? (
          <Thumb id={p.coverId} alt={s.name} width={640} className="h-full w-full transition duration-300 group-hover:scale-[1.02]" />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[var(--bg-subtle)] to-[var(--bg-app)] text-[var(--text-muted)]">
            <Clapperboard className="h-9 w-9 opacity-50" />
          </div>
        )}
        <span className="absolute bottom-2.5 right-2.5 rounded-md bg-black/70 px-2 py-0.5 text-xs text-white">{p.count ? `共 ${p.count} 期` : "还没有分集"}</span>
        {p.waiting > 0 && (
          <span className="absolute left-2.5 top-2.5 rounded-md bg-amber-500 px-2 py-0.5 text-xs font-medium text-white shadow-sm">
            {p.waiting} 期待我确认
          </span>
        )}
      </div>
      <div className="mt-3 space-y-1 px-0.5">
        <h3 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">{s.name}</h3>
        {s.description && <p className="line-clamp-2 text-sm leading-snug text-[var(--text-secondary)]">{s.description}</p>}
        {p.latest && (
          <p className="truncate text-xs text-[var(--text-muted)]">
            最新：第 {p.latest.episode_no} 期 · {p.latest.title} · {timeAgo(p.latest.updated_at)}
          </p>
        )}
      </div>
    </a>
  );
}

export function HomePage() {
  const toast = useToast();
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  const [series, setSeries] = useState<Series[] | null>(null);
  const [creating, setCreating] = useState(false);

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

  const projects = useMemo<ProjectCardData[]>(() => {
    if (!series || !episodes) return [];
    const bySeries = new Map<string, Episode[]>();
    for (const e of episodes) {
      const list = bySeries.get(e.series_id);
      if (list) list.push(e);
      else bySeries.set(e.series_id, [e]);
    }
    const out = series.map((s) => {
      const eps = (bySeries.get(s.id) || []).slice().sort((a, b) => b.episode_no - a.episode_no);
      const withCover = eps.find((e) => e.cover_id);
      return {
        series: s,
        coverId: withCover?.cover_id || s.anchor_id || null,
        count: eps.length || s.episode_count || 0,
        waiting: eps.filter((e) => e.checkpoint_status === "waiting_review").length,
        latest: eps[0] || null,
      };
    });
    // 最近有动静的项目排前面
    const stamp = (p: ProjectCardData) => [p.series.updated_at, ...(bySeries.get(p.series.id) || []).map((e) => e.updated_at)].sort().pop() || "";
    return out.sort((a, b) => stamp(b).localeCompare(stamp(a)));
  }, [series, episodes]);

  const waiting = useMemo(() => (episodes || []).filter((e) => e.checkpoint_status === "waiting_review"), [episodes]);

  if (!episodes || !series) {
    return (
      <div className="grid gap-x-5 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="aspect-video" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {waiting.length > 0 && (
        <section aria-label="待我确认" className="rounded-2xl bg-amber-500/[0.07] p-3 ring-1 ring-amber-500/20 sm:p-4">
          <h2 className="mb-2.5 text-sm font-semibold text-amber-800 dark:text-amber-300">待我确认 · {waiting.length}</h2>
          <div className="flex gap-2.5 overflow-x-auto pb-1">
            {waiting.map((e) => (
              <a
                key={e.id}
                href={paths.episode(e)}
                className="flex w-64 shrink-0 items-center gap-2.5 rounded-xl bg-[var(--bg-surface)] p-1.5 ring-1 ring-[var(--border)] transition hover:ring-[var(--border-strong)]"
              >
                <div className="aspect-video w-20 shrink-0 overflow-hidden rounded-lg">
                  {e.cover_id ? <Thumb id={e.cover_id} alt="" width={160} className="h-full w-full" /> : <div className="h-full w-full bg-[var(--bg-subtle)]" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{e.title}</div>
                  <div className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                    {e.series_name} · 第 {e.episode_no} 期
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </a>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-lg font-semibold">项目</h1>
          {projects.length > 0 && (
            <Button variant="primary" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
              新建项目
            </Button>
          )}
        </div>
        {projects.length === 0 ? (
          <Empty
            action={
              <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
                新建项目
              </Button>
            }
          >
            还没有项目。可以自己新建一个，也可以让助手开始做第一期。
          </Empty>
        ) : (
          <div className="grid gap-x-5 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => (
              <ProjectCard key={p.series.id} p={p} />
            ))}
          </div>
        )}
      </section>

      <ProjectFormModal
        open={creating}
        onClose={() => setCreating(false)}
        takenIds={series.map((s) => s.id)}
        onSaved={(s) => {
          setCreating(false);
          navigate(paths.series(s.id));
        }}
      />
    </div>
  );
}
