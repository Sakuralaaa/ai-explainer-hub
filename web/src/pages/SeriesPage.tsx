import { useEffect, useState } from "react";
import { ChevronDown, ChevronLeft } from "lucide-react";
import type { Episode, Series } from "../lib/types";
import { api, ApiError } from "../lib/api";
import { SERIES_GROUPS, SERIES_UPLOAD_TARGETS } from "../lib/assets";
import { useLive } from "../lib/live";
import { paths, setQuery } from "../lib/router";
import { useRoute } from "../lib/router";
import { nudgeLive } from "../lib/live";
import { useToast } from "../lib/toast";
import { AssetBrowser } from "../components/AssetBrowser";
import { EpisodeCard } from "../components/EpisodeCard";
import { MarkdownViewer } from "../components/MarkdownViewer";
import { Button } from "../ui/Button";
import { Card, Empty, Skeleton } from "../ui/Card";
import { Input, TextArea } from "../ui/Field";
import { Tabs } from "../ui/Tabs";

type Tab = "assets" | "episodes" | "style";

function Advanced({ series, onSaved }: { series: Series; onSaved: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(series.name);
  const [desc, setDesc] = useState(series.description);
  const [style, setStyle] = useState(series.user_style_md);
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
      await api.patchSeries(series.id, { name, description: desc, user_style_md: style, config: cfg });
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
            <span className="text-[var(--text-secondary)]">系列名称</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="text-[var(--text-secondary)]">一句话介绍</span>
            <Input value={desc} onChange={(e) => setDesc(e.target.value)} />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="text-[var(--text-secondary)]">风格说明（助手做每一期都会照着这个来）</span>
            <TextArea rows={8} value={style} onChange={(e) => setStyle(e.target.value)} />
          </label>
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
  const tab: Tab = t === "episodes" || t === "style" ? t : "assets";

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

  if (missing) return <Empty>找不到这个系列</Empty>;
  if (!series) return <Skeleton className="h-64" />;

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <a href={paths.home(series.id)} className="inline-flex items-center text-sm text-[var(--text-muted)] hover:text-[var(--text-primary)]">
          <ChevronLeft className="h-4 w-4" /> 成片库
        </a>
        <h1 className="text-xl font-semibold sm:text-2xl">{series.name}</h1>
        {series.description && <p className="text-sm text-[var(--text-secondary)]">{series.description}</p>}
      </header>

      <div className="space-y-5">
        <Tabs<Tab>
          value={tab}
          onChange={(v) => setQuery({ tab: v === "assets" ? undefined : v })}
          items={[
            { id: "assets", label: "系列素材" },
            { id: "episodes", label: `分集 ${episodes.length}` },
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
            <div className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4">
              {episodes.map((e) => (
                <EpisodeCard key={e.id} ep={e} showSeries={false} />
              ))}
            </div>
          ) : (
            <Empty>这个系列还没有分集</Empty>
          ))}
        {tab === "style" && (
          <Card className="p-5">
            {series.user_style_md.trim() ? <MarkdownViewer content={series.user_style_md} /> : <p className="text-sm text-[var(--text-muted)]">还没有写风格说明</p>}
          </Card>
        )}
      </div>

      <Advanced key={series.updated_at} series={series} onSaved={load} />
    </div>
  );
}
