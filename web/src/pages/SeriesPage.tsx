import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp, ChevronDown, Pencil, Plus, Search } from "lucide-react";
import type { Episode, Series } from "../lib/types";
import { api, ApiError } from "../lib/api";
import { SERIES_GROUPS, SERIES_UPLOAD_TARGETS } from "../lib/assets";
import { useLive } from "../lib/live";
import { navigate, paths, setQuery } from "../lib/router";
import { useRoute } from "../lib/router";
import { nudgeLive } from "../lib/live";
import { useToast } from "../lib/toast";
import { AssetBrowser } from "../components/AssetBrowser";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { EpisodeCard } from "../components/EpisodeCard";
import { MarkdownViewer } from "../components/MarkdownViewer";
import { EpisodeFormModal, ProjectFormModal, TypeToConfirmModal } from "../components/ManageDialogs";
import { Button } from "../ui/Button";
import { Card, Empty, Skeleton } from "../ui/Card";
import { TextArea } from "../ui/Field";
import { Tabs } from "../ui/Tabs";
import { FilterPill } from "../ui/Chip";

type StatusFilter = "all" | "waiting" | "working" | "topublish" | "done";
const STATUS_FILTERS: { id: StatusFilter; label: string; test: (e: Episode) => boolean }[] = [
  { id: "all", label: "全部", test: () => true },
  { id: "waiting", label: "待我确认", test: (e) => e.checkpoint_status === "waiting_review" },
  { id: "working", label: "制作中", test: (e) => e.checkpoint_status === "working" || e.checkpoint_status === "changes_requested" },
  { id: "topublish", label: "成片待发布", test: (e) => e.video_kind === "final" && !e.published_platforms?.length },
  { id: "done", label: "已完成", test: (e) => e.checkpoint_status === "approved" || e.checkpoint_status === "published" || e.video_kind === "final" },
];

type Tab = "assets" | "episodes" | "style";

/** Raw series config for agents; name / intro / style live in 编辑项目. */
function Advanced({ series, onSaved }: { series: Series; onSaved: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState(JSON.stringify(series.config ?? {}, null, 2));
  const [busy, setBusy] = useState(false);

  async function save() {
    let cfg: Record<string, unknown>;
    try {
      cfg = JSON.parse(config || "{}");
    } catch {
      toast("error", "系列配置格式不对，请检查括号和引号");
      return;
    }
    setBusy(true);
    try {
      await api.patchSeries(series.id, { config: cfg });
      toast("success", "已保存");
      nudgeLive();
      onSaved();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border-t border-[var(--border)] pt-4">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer">
        高级设置 <ChevronDown className={`h-4 w-4 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <Card className="mt-3 space-y-4 p-5">
          <label className="block space-y-1.5 text-sm">
            <span className="text-[var(--text-secondary)]">系列配置（给助手读的，一般不用改）</span>
            <TextArea rows={10} value={config} onChange={(e) => setConfig(e.target.value)} className="font-mono text-xs" spellCheck={false} />
          </label>
          <div className="flex justify-end">
            <Button variant="primary" disabled={busy} onClick={save}>
              保存
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}

export default function SeriesPage({ seriesId }: { seriesId: string }) {
  const toast = useToast();
  const route = useRoute();
  const [series, setSeries] = useState<Series | null>(null);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [missing, setMissing] = useState(false);
  const t = route.query.get("tab") as Tab | null;
  const tab: Tab = t === "assets" || t === "style" ? t : "episodes";
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const desc = route.query.get("order") === "desc";
  const [dialog, setDialog] = useState<null | "edit" | "delete" | "newEpisode">(null);
  const nextNo = useMemo(() => episodes.reduce((m, e) => Math.max(m, e.episode_no), 0) + 1, [episodes]);

  const visible = useMemo(() => {
    const f = STATUS_FILTERS.find((x) => x.id === status)!;
    const kw = q.trim().toLowerCase();
    return episodes
      .filter(f.test)
      .filter((e) => !kw || e.title.toLowerCase().includes(kw) || e.topic.toLowerCase().includes(kw) || String(e.episode_no) === kw)
      .sort((a, b) => (desc ? b.episode_no - a.episode_no : a.episode_no - b.episode_no));
  }, [episodes, status, q, desc]);

  async function load() {
    try {
      const [s, e] = await Promise.all([api.getSeries(seriesId), api.listEpisodes(seriesId)]);
      setSeries(s);
      setEpisodes(e.episodes);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setMissing(true);
      else toast("error", (err as Error).message);
    }
  }

  useEffect(() => {
    window.scrollTo(0, 0);
    load();
  }, [seriesId]);
  useLive((c) => {
    if (c.full || c.series_ids.includes(seriesId)) load();
  });

  if (missing)
    return (
      <Empty action={<a href={paths.home()} className="text-sm text-[var(--accent)] hover:underline">回到项目列表</a>}>
        找不到这个项目
      </Empty>
    );
  if (!series) return <Skeleton className="h-64" />;

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Breadcrumbs items={[{ label: "项目", href: paths.home() }, { label: series.name }]} />
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <h1 className="text-xl font-semibold sm:text-2xl">{series.name}</h1>
            {series.description && <p className="text-sm text-[var(--text-secondary)]">{series.description}</p>}
          </div>
          <Button size="sm" className="shrink-0" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setDialog("edit")}>
            编辑项目
          </Button>
        </div>
      </header>

      <div className="space-y-5">
        <Tabs<Tab>
          value={tab}
          onChange={(v) => setQuery({ tab: v === "episodes" ? undefined : v })}
          items={[
            { id: "episodes", label: `分集 ${episodes.length}` },
            { id: "assets", label: "系列素材" },
            { id: "style", label: "风格说明" },
          ]}
        />
        {tab === "assets" && (
          <AssetBrowser
            assets={series.assets || []}
            defs={SERIES_GROUPS}
            onChanged={load}
            upload={{ scope: "series", seriesId: series.id, targets: SERIES_UPLOAD_TARGETS }}
            emptyText="这个系列还没有共享素材（画风、角色、背景音乐等）"
          />
        )}
        {tab === "episodes" &&
          (episodes.length ? (
            <div className="space-y-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="-mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                  {STATUS_FILTERS.map((f) => {
                    const n = episodes.filter(f.test).length;
                    if (f.id !== "all" && n === 0) return null;
                    return (
                      <FilterPill key={f.id} active={status === f.id} onClick={() => setStatus(f.id)} count={n}>
                        {f.label}
                      </FilterPill>
                    );
                  })}
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="primary" size="sm" className="!h-9 shrink-0 !rounded-full" icon={<Plus className="h-4 w-4" />} onClick={() => setDialog("newEpisode")}>
                    新建一期
                  </Button>
                  <button
                    type="button"
                    onClick={() => setQuery({ order: desc ? undefined : "desc" })}
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full px-3 text-xs text-[var(--text-secondary)] ring-1 ring-[var(--border)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <ArrowDownUp className="h-3.5 w-3.5" />
                    {desc ? "最新在前" : "第 1 期在前"}
                  </button>
                  <label className="relative block flex-1 sm:w-52 sm:flex-none">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      placeholder="搜索这个项目"
                      className="h-9 w-full rounded-full bg-[var(--bg-surface)] pl-9 pr-3 text-sm ring-1 ring-[var(--border)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                    />
                  </label>
                </div>
              </div>
              {visible.length ? (
                <div className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4">
                  {visible.map((e) => (
                    <EpisodeCard key={e.id} ep={e} showSeries={false} />
                  ))}
                </div>
              ) : (
                <Empty>没有符合条件的分集</Empty>
              )}
            </div>
          ) : (
            <Empty
              action={
                <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setDialog("newEpisode")}>
                  新建第 1 期
                </Button>
              }
            >
              这个项目还没有分集。可以自己新建一期、上传成片，也可以让助手开始做。
            </Empty>
          ))}
        {tab === "style" && (
          <Card className="relative p-5">
            <Button size="sm" variant="ghost" className="absolute right-3 top-3" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setDialog("edit")}>
              修改
            </Button>
            {series.user_style_md.trim() ? <MarkdownViewer content={series.user_style_md} /> : <p className="text-sm text-[var(--text-muted)]">还没有写风格说明</p>}
          </Card>
        )}
      </div>

      <Advanced key={series.updated_at} series={series} onSaved={load} />

      <ProjectFormModal
        open={dialog === "edit"}
        onClose={() => setDialog(null)}
        series={series}
        onSaved={() => {
          setDialog(null);
          load();
        }}
        onDelete={() => setDialog("delete")}
      />
      <TypeToConfirmModal
        open={dialog === "delete"}
        onClose={() => setDialog(null)}
        title="删除项目"
        expected={series.name}
        prompt={`确认删除，请输入项目名称「${series.name}」`}
        confirmLabel="永久删除"
        onConfirm={async () => {
          try {
            await api.deleteSeries(series.id);
            toast("success", "项目已删除");
            nudgeLive();
            navigate(paths.home(), true);
          } catch (e) {
            toast("error", (e as Error).message);
          }
        }}
      >
        会一并删除这个项目下的全部 {episodes.length} 期分集，以及所有成片、图片、配音、文稿和留言，删除后无法恢复。
      </TypeToConfirmModal>
      <EpisodeFormModal
        open={dialog === "newEpisode"}
        onClose={() => setDialog(null)}
        seriesId={series.id}
        nextNo={nextNo}
        takenSlugs={episodes.map((e) => e.slug)}
        onSaved={(ep) => {
          setDialog(null);
          navigate(paths.episode(ep));
        }}
      />
    </div>
  );
}
