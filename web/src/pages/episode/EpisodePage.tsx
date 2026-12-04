import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { ChevronLeft } from "lucide-react";
import type { Comment, Episode, StageMeta } from "../../lib/types";
import { api, ApiError } from "../../lib/api";
import { EPISODE_GROUPS, EPISODE_UPLOAD_TARGETS, groupVersions, isShotImage, parseChapters, parseShots } from "../../lib/assets";
import { baseName, stripExt, timeAgo, naturalCompare } from "../../lib/format";
import { episodeChip, friendlyActor, VIDEO_NAMES } from "../../lib/labels";
import { useLive } from "../../lib/live";
import { paths, setQuery } from "../../lib/router";
import { useToast } from "../../lib/toast";
import { AssetBrowser } from "../../components/AssetBrowser";
import { Chip } from "../../ui/Chip";
import { Empty, Skeleton } from "../../ui/Card";
import { Tabs } from "../../ui/Tabs";
import { Player } from "./Player";
import { ReviewBanner } from "./ReviewBanner";
import { ShotsTab, shotKey } from "./ShotsTab";
import { ProgressTab } from "./ProgressTab";
import { MoreActions } from "./MoreActions";

const DocsTab = lazy(() => import("./DocsTab"));
const Lightbox = lazy(() => import("../../components/Lightbox"));

type Tab = "shots" | "assets" | "docs" | "progress";
const TABS: Tab[] = ["shots", "assets", "docs", "progress"];
const VIDEO_ORDER = Object.keys(VIDEO_NAMES);
const COVER_ORDER = ["publish/cover.jpg", "out/cover.png", "out/cover.jpg", "public/assets/shots/cover-bg.png"];

export default function EpisodePage({ episodeId, stages, query }: { episodeId: string; stages: StageMeta[]; query: URLSearchParams }) {
  const toast = useToast();
  const [ep, setEp] = useState<Episode | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [docs, setDocs] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState(false);
  const [coverOpen, setCoverOpen] = useState(false);
  const tabParam = query.get("tab") as Tab | null;
  const tab: Tab = tabParam && TABS.includes(tabParam) ? tabParam : "shots";

  async function load() {
    try {
      const [detail, c, d] = await Promise.all([
        api.getEpisode(episodeId),
        api.listComments(episodeId),
        api.getDocs(episodeId, ["publish/bilibili.md", "shots.json"]),
      ]);
      setEp(detail);
      setComments(c.comments);
      setDocs(d.docs);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setMissing(true);
      else toast("error", (e as Error).message);
    }
  }

  const reloadComments = () => api.listComments(episodeId).then((c) => setComments(c.comments));

  useEffect(() => {
    window.scrollTo(0, 0);
    load();
  }, [episodeId]);

  useLive((c) => {
    if (c.full || c.episode_ids.includes(ep?.id ?? episodeId)) load();
  });

  const groups = useMemo(() => groupVersions(ep?.assets || []), [ep?.assets]);
  const videos = useMemo(
    () =>
      groups
        .filter((g) => g.active.mime_type.startsWith("video/"))
        .sort((a, b) => {
          const ia = VIDEO_ORDER.indexOf(a.active.logical_path);
          const ib = VIDEO_ORDER.indexOf(b.active.logical_path);
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || naturalCompare(a.active.logical_path, b.active.logical_path);
        }),
    [groups]
  );
  const cover = useMemo(() => {
    for (const p of COVER_ORDER) {
      const g = groups.find((x) => x.active.logical_path === p);
      if (g) return g;
    }
    return groups.find((g) => g.active.category === "cover" && g.active.mime_type.startsWith("image/"));
  }, [groups]);
  const shots = useMemo(() => groups.filter((g) => isShotImage(g.active)), [groups]);
  const voiceByShot = useMemo(() => {
    const m: Record<string, string> = {};
    for (const g of groups) {
      const a = g.active;
      if (a.mime_type.startsWith("audio/") && !/bgm/i.test(a.logical_path)) m[a.shot_id || stripExt(baseName(a.logical_path))] = a.id;
    }
    return m;
  }, [groups]);
  const chapters = useMemo(() => parseChapters(docs["publish/bilibili.md"]), [docs]);
  const shotInfo = useMemo(() => parseShots(docs["shots.json"]), [docs]);

  if (missing) {
    return (
      <Empty action={<a href={paths.home()} className="text-sm text-[var(--accent)] hover:underline">回到成片库</a>}>
        找不到这一期，可能已经被删除了
      </Empty>
    );
  }
  if (!ep) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="aspect-video lg:w-[calc(100%-340px)]" />
      </div>
    );
  }

  const chip = episodeChip({ checkpoint_status: ep.checkpoint_status, video_kind: videos[0]?.active.logical_path === "out/final.mp4" ? "final" : null });
  const openComments = comments.filter((c) => c.status === "open").length;
  const rejected = shots.filter((g) => g.active.review_status === "rejected").length;
  const tVal = Number(query.get("t"));

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <div className="flex items-center gap-1 text-sm text-[var(--text-muted)]">
          <a href={paths.home()} className="inline-flex items-center hover:text-[var(--text-primary)]">
            <ChevronLeft className="h-4 w-4" />
            成片库
          </a>
          <span>/</span>
          <a href={paths.series(ep.series_id)} className="truncate hover:text-[var(--text-primary)]">
            {ep.series_name}
          </a>
        </div>
        <h1 className="text-xl font-semibold leading-snug sm:text-2xl">{ep.title}</h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--text-muted)]">
          <span>第 {ep.episode_no} 期</span>
          <Chip tone={chip.tone}>{chip.label}</Chip>
          {ep.locked_by && <span>{friendlyActor(ep.locked_by)} 正在做</span>}
          <span>更新于 {timeAgo(ep.updated_at)}</span>
        </div>
      </header>

      <Player
        key={ep.id}
        ep={ep}
        videos={videos}
        cover={cover}
        chapters={chapters}
        comments={comments}
        onCommentsChanged={() => {
          reloadComments();
        }}
        initialVideo={query.get("v")}
        initialT={isFinite(tVal) && tVal > 0 ? tVal : null}
        onOpenCover={() => setCoverOpen(true)}
      />

      <ReviewBanner ep={ep} stages={stages} openComments={openComments} rejectedShots={rejected} onDone={load} />

      <div className="space-y-5">
        <Tabs<Tab>
          value={tab}
          onChange={(t) => setQuery({ tab: t === "shots" ? undefined : t })}
          items={[
            { id: "shots", label: "镜头" },
            { id: "assets", label: "素材" },
            { id: "docs", label: "文稿" },
            { id: "progress", label: "进度" },
          ]}
        />
        {tab === "shots" && <ShotsTab shots={shots} voiceByShot={voiceByShot} shotInfo={shotInfo} onChanged={load} />}
        {tab === "assets" && (
          <AssetBrowser
            assets={ep.assets || []}
            defs={EPISODE_GROUPS}
            onChanged={load}
            upload={{ scope: "episode", seriesId: ep.series_id, episodeId: ep.id, targets: EPISODE_UPLOAD_TARGETS }}
            caption={(g) => (isShotImage(g.active) ? shotInfo[shotKey(g.active)]?.narration : undefined)}
            emptyText="这一期还没有素材"
          />
        )}
        {tab === "docs" && (
          <Suspense fallback={<p className="text-sm text-[var(--text-muted)]">正在读取…</p>}>
            <DocsTab ep={ep} onChanged={load} />
          </Suspense>
        )}
        {tab === "progress" && <ProgressTab ep={ep} stages={stages} onChanged={load} />}
      </div>

      <MoreActions ep={ep} onChanged={load} />

      {coverOpen && cover && (
        <Suspense fallback={null}>
          <Lightbox
            groups={[cover]}
            index={0}
            onIndex={() => {}}
            onClose={() => setCoverOpen(false)}
            reviewable={() => true}
            onReview={async (a, s, note) => {
              await api.reviewAsset(a.id, s, note);
              load();
            }}
            onActivate={async (a) => {
              await api.activateAsset(a.id);
              load();
            }}
            name={() => "封面"}
          />
        </Suspense>
      )}
    </div>
  );
}
