import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowLeft,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Code2,
  Download,
  Eye,
  FileText,
  Film,
  Frame,
  Gauge,
  History,
  Images,
  Lock,
  MessageSquareWarning,
  Mic,
  Plus,
  RefreshCw,
  Save,
  Send,
  Unlock,
  Upload,
} from "lucide-react";
import { api, formatBytes, formatTime, naturalCompare } from "../api";
import type { ActivityLog, Asset, CheckpointStatus, Episode, StageMeta } from "../types";
import { AssetGrid, AudioList, CollapsibleSection, type ShotMeta } from "./AssetGrid";
import { DropUploadModal } from "./DropUploadModal";
import { MarkdownViewer } from "./MarkdownViewer";

const STATUS_META: Record<CheckpointStatus, { label: string; cls: string; dot: string }> = {
  working: {
    label: "制作中",
    cls: "bg-slate-500/12 text-slate-600 dark:text-slate-300 border-slate-500/25",
    dot: "bg-slate-400",
  },
  waiting_review: {
    label: "待你确认",
    cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
    dot: "bg-amber-500",
  },
  approved: {
    label: "已批准继续",
    cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    dot: "bg-emerald-500",
  },
  changes_requested: {
    label: "需修改返工",
    cls: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
    dot: "bg-rose-500",
  },
  published: {
    label: "已发布",
    cls: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
    dot: "bg-indigo-500",
  },
};

const DOC_GROUPS: { title: string; keys: string[] }[] = [
  { title: "发布与质检", keys: ["publish/bilibili.md", "qc/report.md"] },
  { title: "脚本与分镜", keys: ["script.md", "storyboard.md", "shots.json", "brief.md", "research.md"] },
];

const VIDEO_LABELS: Record<string, { label: string; priority: number }> = {
  "out/final.mp4": { label: "最终成片", priority: 1 },
  "out/shots/sample.mp4": { label: "30s 样片", priority: 2 },
  "out/video.mp4": { label: "原始渲染", priority: 3 },
};

const COVER_LABELS: Record<string, { label: string; priority: number }> = {
  "publish/cover.jpg": { label: "发布 JPG", priority: 1 },
  "out/cover.png": { label: "高清 PNG", priority: 2 },
  "out/cover-guides.png": { label: "4:3 标尺", priority: 3 },
  "public/assets/shots/cover-bg.png": { label: "纯背景", priority: 4 },
};

interface ChapterMark {
  label: string;
  ts: string;
  seconds: number;
}

function parseChapters(bilibiliMd: string | undefined): ChapterMark[] {
  if (!bilibiliMd) return [];
  const out: ChapterMark[] = [];
  for (const line of bilibiliMd.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d{2}):(\d{2})\s+(.+)$/);
    if (m) {
      const mins = parseInt(m[1], 10);
      const secs = parseInt(m[2], 10);
      out.push({ ts: `${m[1]}:${m[2]}`, seconds: mins * 60 + secs, label: m[3].trim() });
    }
  }
  return out;
}

interface Props {
  episodeId: string;
  stages: StageMeta[];
  onBack: () => void;
  onListRefresh: () => void;
  onToast: (kind: "success" | "error" | "info", msg: string) => void;
}

export function EpisodeView({ episodeId, stages, onBack, onListRefresh, onToast }: Props) {
  const [ep, setEp] = useState<Episode | null>(null);
  const [activity, setActivity] = useState<ActivityLog[]>([]);
  const [tab, setTab] = useState<"delivery" | "shots" | "qc_audio" | "docs" | "handoff">("delivery");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Screening controls
  const videoRef = useRef<HTMLVideoElement>(null);
  const [selectedVideoPath, setSelectedVideoPath] = useState("");
  const [playbackRate, setPlaybackRate] = useState(1);
  const [selectedCoverPath, setSelectedCoverPath] = useState("");
  const [show43Mask, setShow43Mask] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);

  // Docs & review state
  const [handoffDraft, setHandoffDraft] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [selectedDoc, setSelectedDoc] = useState("publish/bilibili.md");
  const [docMode, setDocMode] = useState<"preview" | "edit">("preview");
  const [docDraft, setDocDraft] = useState("");
  const [newDocName, setNewDocName] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const [detail, act] = await Promise.all([
        api.getEpisode(episodeId),
        api.listActivity({ episode_id: episodeId, limit: 50 }),
      ]);
      setEp(detail);
      setActivity(act.activity);
      setHandoffDraft(detail.handoff_md || "");
      setReviewNote(detail.checkpoint_note || "");
      const docs = detail.docs || {};
      const available = Object.keys(docs);
      const preferred =
        docs[selectedDoc] !== undefined
          ? selectedDoc
          : available.includes("publish/bilibili.md")
          ? "publish/bilibili.md"
          : available.includes("script.md")
          ? "script.md"
          : available[0] || "script.md";
      setSelectedDoc(preferred);
      setDocDraft(docs[preferred] || "");
    } catch (e) {
      onToast("error", (e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [episodeId]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
  }, [playbackRate, selectedVideoPath]);

  const buckets = useMemo(() => {
    const all = ep?.assets || [];
    const activeOnly = all.filter((a) => a.is_active);

    const videos = activeOnly
      .filter((a) => a.mime_type.startsWith("video/") || a.logical_path.endsWith(".mp4"))
      .sort((a, b) => {
        const pa = VIDEO_LABELS[a.logical_path]?.priority ?? 99;
        const pb = VIDEO_LABELS[b.logical_path]?.priority ?? 99;
        return pa - pb || naturalCompare(a.logical_path, b.logical_path);
      });

    const covers = activeOnly
      .filter(
        (a) =>
          a.logical_path in COVER_LABELS ||
          (a.category === "cover" && !a.logical_path.startsWith("qc/"))
      )
      .sort((a, b) => {
        const pa = COVER_LABELS[a.logical_path]?.priority ?? 99;
        const pb = COVER_LABELS[b.logical_path]?.priority ?? 99;
        return pa - pb || naturalCompare(a.logical_path, b.logical_path);
      });

    const subtitles = activeOnly.filter((a) => a.logical_path.endsWith(".srt"));

    const shotImages = all.filter(
      (a) =>
        (a.logical_path.startsWith("public/assets/shots/") ||
          a.logical_path.startsWith("public/assets/characters/")) &&
        a.logical_path !== "public/assets/shots/cover-bg.png"
    );

    const qcSheets = all.filter(
      (a) => a.logical_path.startsWith("qc/sheet_") || a.logical_path.startsWith("qc/preview-")
    );

    const qcFrames = all.filter(
      (a) =>
        a.logical_path.startsWith("qc/frames/") ||
        (a.logical_path.startsWith("out/shots/") && a.mime_type.startsWith("image/"))
    );

    const audios = all.filter(
      (a) => a.logical_path.startsWith("audio/") || a.mime_type.startsWith("audio/")
    );

    const coveredPaths = new Set([
      ...videos.map((a) => a.logical_path),
      ...covers.map((a) => a.logical_path),
      ...subtitles.map((a) => a.logical_path),
      ...shotImages.map((a) => a.logical_path),
      ...qcSheets.map((a) => a.logical_path),
      ...qcFrames.map((a) => a.logical_path),
      ...audios.map((a) => a.logical_path),
    ]);
    const others = all.filter((a) => !coveredPaths.has(a.logical_path));

    return { videos, covers, subtitles, shotImages, qcSheets, qcFrames, audios, others };
  }, [ep?.assets]);

  // Combine shots.json narration + audio/vo/<shot>.mp3 URL
  const shotMetaMap = useMemo(() => {
    const map: Record<string, ShotMeta> = {};
    const audioByShot: Record<string, string> = {};
    for (const a of buckets.audios) {
      if (!a.is_active) continue;
      const base = (a.logical_path.split("/").pop() || "").replace(/\.[^.]+$/, "");
      audioByShot[base] = a.url;
    }
    const raw = ep?.docs?.["shots.json"];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        for (const s of parsed?.shots || []) {
          if (!s?.id) continue;
          const sid = String(s.id);
          map[sid] = {
            chapter: s.chapter,
            narration: s.narration,
            component: s.component,
            audioUrl: audioByShot[sid],
          };
        }
      } catch {
        // ignore invalid json
      }
    }
    return map;
  }, [ep?.docs, buckets.audios]);

  const chapters = useMemo(() => parseChapters(ep?.docs?.["publish/bilibili.md"]), [ep?.docs]);

  const activeVideo: Asset | undefined =
    buckets.videos.find((v) => v.logical_path === selectedVideoPath) || buckets.videos[0];
  const activeCover: Asset | undefined =
    buckets.covers.find((c) => c.logical_path === selectedCoverPath) || buckets.covers[0];
  const activeSrt: Asset | undefined = buckets.subtitles[0];

  const extraDocKeys = useMemo(() => {
    const known = new Set(DOC_GROUPS.flatMap((g) => g.keys));
    return Object.keys(ep?.docs || {})
      .filter((k) => !known.has(k))
      .sort(naturalCompare);
  }, [ep?.docs]);

  function switchDoc(key: string) {
    setSelectedDoc(key);
    setDocDraft(ep?.docs?.[key] || "");
    setDocMode(key.endsWith(".md") ? "preview" : "edit");
  }

  function jumpToSecond(sec: number) {
    if (!videoRef.current) return;
    videoRef.current.currentTime = sec;
    videoRef.current.play().catch(() => {});
  }

  async function updatePatch(patch: Record<string, unknown>, msg: string) {
    if (!ep) return;
    setSaving(true);
    try {
      await api.patchEpisode(ep.id, patch);
      await load();
      onListRefresh();
      onToast("success", msg);
    } catch (e) {
      onToast("error", (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function forceUnlock() {
    if (!ep) return;
    setSaving(true);
    try {
      await api.releaseEpisode(ep.id, {});
      await load();
      onListRefresh();
      onToast("info", "已释放认领锁");
    } catch (e) {
      onToast("error", (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (loading && !ep) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-32 rounded-2xl studio-surface" />
        <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
          <div className="aspect-video rounded-2xl studio-surface" />
          <div className="aspect-video rounded-2xl studio-surface" />
        </div>
      </div>
    );
  }
  if (!ep) {
    return (
      <div className="studio-surface rounded-2xl p-10 text-center space-y-3">
        <div className="text-sm text-[var(--text-secondary)]">未找到分集</div>
        <button onClick={onBack} className="text-xs text-[var(--accent)] underline">
          返回分集列表
        </button>
      </div>
    );
  }

  const st = STATUS_META[ep.checkpoint_status] || STATUS_META.working;
  const pullCmd = `python3 explainer_hub.py pull --series ${ep.series_id} --episode ${ep.slug} --dir ./${ep.slug} --claim`;
  const rejectedShots = buckets.shotImages.filter((a) => a.is_active && a.review_status === "rejected").length;
  const uniqueShotCount = new Set(buckets.shotImages.map((a) => a.logical_path)).size;
  const uniqueAudioCount = new Set(buckets.audios.map((a) => a.logical_path)).size;
  const uniqueSheetCount = new Set(buckets.qcSheets.map((a) => a.logical_path)).size;
  const uniqueFrameCount = new Set(buckets.qcFrames.map((a) => a.logical_path)).size;

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="studio-surface rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5 min-w-0">
            <button
              onClick={onBack}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回分集列表
            </button>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="rounded-lg bg-[var(--accent)] px-2 py-0.5 text-xs font-mono font-bold text-white">
                EP{String(ep.episode_no).padStart(2, "0")}
              </span>
              <h1 className="text-lg sm:text-xl font-bold tracking-tight">{ep.title}</h1>
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${st.cls}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                {st.label}
                {ep.checkpoint_no ? ` · 确认点 ${ep.checkpoint_no}` : ""}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
              <span className="font-mono">阶段 {ep.stage}/9</span>
              {ep.topic && <span>· {ep.topic}</span>}
              <span>· 更新于 {formatTime(ep.updated_at)}</span>
              {ep.locked_by ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 font-medium text-amber-600 dark:text-amber-400">
                  <Lock className="h-3 w-3" />
                  {ep.locked_by} 正在作业
                  <button onClick={forceUnlock} className="ml-1 underline hover:opacity-80 cursor-pointer">
                    强制解锁
                  </button>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <Unlock className="h-3 w-3" />
                  空闲，可接力
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={`/api/episodes/${encodeURIComponent(ep.id)}/export-zip`}
              className="inline-flex items-center gap-1.5 rounded-lg studio-surface hover:border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold transition"
              title="打包下载封面 + 字幕 + B 站发布包 + QC 报告 (.zip)"
            >
              <Archive className="h-3.5 w-3.5 text-[var(--accent)]" />
              导出发布包
            </a>
            <button
              onClick={() => setUploadOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              上传素材
            </button>
            <button
              onClick={() => {
                navigator.clipboard.writeText(pullCmd);
                setCopiedCmd(true);
                onToast("info", "已复制 CLI 拉取命令");
                setTimeout(() => setCopiedCmd(false), 1800);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg studio-surface hover:border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
              title={pullCmd}
            >
              {copiedCmd ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
              拉取命令
            </button>
            <button
              onClick={load}
              className="rounded-lg studio-surface hover:border-[var(--border-strong)] p-1.5 text-[var(--text-secondary)] cursor-pointer"
              title="刷新"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Decision / Checkpoint Review Bar */}
        <div className="rounded-xl studio-subtle p-2.5 flex flex-col sm:flex-row gap-2 sm:items-center">
          <input
            type="text"
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="填写审片结论或返工指令（下任接力 Agent 会第一时间读取）..."
            className="studio-input flex-1 rounded-lg px-3 py-1.5 text-xs"
          />
          <div className="flex flex-wrap gap-1.5 shrink-0">
            <button
              disabled={saving}
              onClick={() =>
                updatePatch({ checkpoint_status: "approved", checkpoint_note: reviewNote }, "已批准通过")
              }
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              批准通过
            </button>
            <button
              disabled={saving}
              onClick={() =>
                updatePatch({ checkpoint_status: "changes_requested", checkpoint_note: reviewNote }, "已退回修改")
              }
              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
            >
              <MessageSquareWarning className="h-3.5 w-3.5" />
              要求修改
            </button>
            <button
              disabled={saving}
              onClick={() =>
                updatePatch(
                  { checkpoint_status: "published", stage: 9, checkpoint_note: reviewNote },
                  "已标记为已发布"
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              标为已发布
            </button>
          </div>
        </div>
      </div>

      {/* Clean Studio Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--border)]">
        {[
          { id: "delivery", label: "放映室 & 封面", icon: Film, badge: buckets.videos.length || undefined },
          {
            id: "shots",
            label: `镜头审片 (${uniqueShotCount})`,
            icon: Images,
            alert: rejectedShots || undefined,
          },
          {
            id: "qc_audio",
            label: `质检与配音 (${uniqueSheetCount + uniqueAudioCount})`,
            icon: Mic,
          },
          { id: "docs", label: `发布包 & 文稿 (${ep.doc_keys.length})`, icon: FileText },
          { id: "handoff", label: "阶段与接力", icon: History },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id as typeof tab)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition cursor-pointer ${
                active
                  ? "border-[var(--accent)] text-[var(--text-primary)]"
                  : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
              {item.badge && (
                <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.2 text-[10px] text-[var(--accent)] font-mono">
                  {item.badge}
                </span>
              )}
              {item.alert && (
                <span className="rounded-full bg-rose-500 px-1.5 py-0.2 text-[10px] text-white font-mono">
                  {item.alert} 打回
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Cinema Screening Room + Cover Studio */}
      {tab === "delivery" && (
        <div className="space-y-5">
          <div className="grid gap-5 xl:grid-cols-[1.55fr_1fr]">
            {/* Left: Cinema Player Card */}
            <div className="studio-surface rounded-2xl overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
                  <span className="text-xs font-bold tracking-tight">放映室</span>
                  <div className="flex flex-wrap gap-1 ml-1">
                    {buckets.videos.map((v) => {
                      const meta = VIDEO_LABELS[v.logical_path];
                      const selected = activeVideo?.id === v.id;
                      return (
                        <button
                          key={v.id}
                          onClick={() => setSelectedVideoPath(v.logical_path)}
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                            selected
                              ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                              : "studio-subtle text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {meta ? meta.label : v.logical_path.split("/").pop()}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Speed control */}
                {activeVideo && (
                  <div className="inline-flex items-center gap-1 text-[11px]">
                    <Gauge className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    {[0.75, 1, 1.25, 1.5, 2].map((r) => (
                      <button
                        key={r}
                        onClick={() => setPlaybackRate(r)}
                        className={`rounded px-1.5 py-0.5 font-mono transition cursor-pointer ${
                          playbackRate === r
                            ? "bg-[var(--accent)] text-white"
                            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {r}x
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {activeVideo ? (
                <>
                  <div className="bg-[#090B10] aspect-video flex items-center justify-center">
                    <video
                      ref={videoRef}
                      key={activeVideo.id}
                      src={activeVideo.url}
                      controls
                      playsInline
                      preload="metadata"
                      poster={activeCover?.url}
                      className="w-full h-full object-contain"
                    />
                  </div>

                  {/* Interactive Chapter Jump Bar */}
                  {chapters.length > 0 && activeVideo.logical_path !== "out/shots/sample.mp4" && (
                    <div className="px-4 py-2.5 border-t border-[var(--border)] bg-[var(--bg-subtle)]/50">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] mr-1">
                          章节跳转
                        </span>
                        {chapters.map((ch) => (
                          <button
                            key={ch.ts}
                            onClick={() => jumpToSecond(ch.seconds)}
                            className="inline-flex items-center gap-1 rounded-md studio-surface hover:border-[var(--accent)] px-2 py-0.5 text-[11px] transition cursor-pointer"
                          >
                            <span className="font-mono text-[10px] text-[var(--accent)]">{ch.ts}</span>
                            <span>{ch.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="px-4 py-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="text-[var(--text-muted)] font-mono text-[11px]">
                      <span className="text-[var(--text-primary)] font-semibold">{activeVideo.logical_path}</span>
                      {" · "}
                      {formatBytes(activeVideo.size_bytes)}
                      {" · v"}
                      {activeVideo.version}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {activeSrt && (
                        <a
                          href={`${activeSrt.url}?download=1`}
                          className="inline-flex items-center gap-1.5 rounded-lg studio-surface hover:border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold transition"
                        >
                          <Download className="h-3.5 w-3.5" />
                          字幕 .srt
                        </a>
                      )}
                      <a
                        href={`${activeVideo.url}?download=1`}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--text-primary)] text-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-semibold hover:opacity-90 transition"
                      >
                        <Download className="h-3.5 w-3.5" />
                        下载视频
                      </a>
                    </div>
                  </div>
                </>
              ) : (
                <div className="aspect-video flex flex-col items-center justify-center p-8 text-center text-xs text-[var(--text-muted)] bg-[var(--bg-subtle)]/40">
                  <Film className="h-10 w-10 opacity-25 mb-2" />
                  <div className="font-medium text-[var(--text-secondary)]">暂未上传成片或样片</div>
                  <div className="mt-1">渲染完成后推送即可直接在此审片</div>
                </div>
              )}
            </div>

            {/* Right: Cover Studio Card */}
            <div className="studio-surface rounded-2xl overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold">封面工作室</span>
                <div className="flex flex-wrap items-center gap-1">
                  {buckets.covers.map((c) => {
                    const meta = COVER_LABELS[c.logical_path];
                    const selected = activeCover?.id === c.id;
                    return (
                      <button
                        key={c.id}
                        onClick={() => setSelectedCoverPath(c.logical_path)}
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                          selected
                            ? "bg-[var(--accent)] text-white"
                            : "studio-subtle text-[var(--text-secondary)]"
                        }`}
                      >
                        {meta ? meta.label : c.logical_path.split("/").pop()}
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeCover ? (
                <>
                  <div className="relative checkerboard aspect-video flex items-center justify-center overflow-hidden">
                    <img
                      src={activeCover.url}
                      alt={activeCover.logical_path}
                      className="w-full h-full object-contain"
                    />
                    {/* Interactive 4:3 Bilibili feed crop simulator */}
                    {show43Mask && (
                      <div className="absolute inset-0 pointer-events-none flex">
                        <div className="w-[12.5%] bg-black/55 backdrop-blur-[1px]" />
                        <div className="flex-1 border-x-2 border-dashed border-amber-400 flex items-end justify-center pb-2">
                          <span className="rounded bg-black/75 px-2 py-0.5 text-[10px] font-mono text-amber-300">
                            B 站首页 4:3 安全裁切区
                          </span>
                        </div>
                        <div className="w-[12.5%] bg-black/55 backdrop-blur-[1px]" />
                      </div>
                    )}
                    <button
                      onClick={() => setShow43Mask((v) => !v)}
                      className={`absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[10px] font-semibold backdrop-blur-sm transition cursor-pointer ${
                        show43Mask
                          ? "bg-amber-400 text-slate-950"
                          : "bg-slate-950/70 text-white hover:bg-slate-950"
                      }`}
                    >
                      <Frame className="h-3 w-3" />
                      4:3 裁切模拟
                    </button>
                  </div>

                  <div className="p-4 border-t border-[var(--border)] space-y-3 flex-1 flex flex-col justify-between">
                    {/* Feed thumbnail simulation */}
                    <div className="flex items-center gap-3 rounded-xl studio-subtle p-2.5">
                      <img
                        src={activeCover.url}
                        alt="小图预览"
                        className="w-24 aspect-[4/3] object-cover rounded-lg border border-[var(--border)] shrink-0"
                      />
                      <div className="min-w-0 text-[11px] space-y-0.5">
                        <div className="font-semibold text-[var(--text-primary)] truncate">
                          {ep.title}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          信息流 4:3 小图可读性预览 · {formatBytes(activeCover.size_bytes)}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <a
                        href={`${activeCover.url}?download=1`}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-3 py-2 text-xs font-semibold text-white transition"
                      >
                        <Download className="h-3.5 w-3.5" />
                        下载封面
                      </a>
                      <button
                        onClick={() => {
                          setSelectedDoc("publish/bilibili.md");
                          setDocDraft(ep.docs?.["publish/bilibili.md"] || "");
                          setDocMode("preview");
                          setTab("docs");
                        }}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg studio-surface hover:border-[var(--border-strong)] px-3 py-2 text-xs font-semibold transition cursor-pointer"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        B 站发布包
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex-1 flex items-center justify-center p-10 text-xs text-[var(--text-muted)]">
                  暂未上传封面图
                </div>
              )}
            </div>
          </div>

          {/* Quick Nav Metric Cards */}
          <div className="grid gap-3 sm:grid-cols-3">
            <button
              onClick={() => setTab("shots")}
              className="studio-surface rounded-2xl p-4 text-left hover:border-[var(--border-strong)] transition flex items-center justify-between cursor-pointer"
            >
              <div>
                <div className="text-[11px] font-medium text-[var(--text-muted)]">镜头插画（支持分镜对照与键盘审片）</div>
                <div className="text-lg font-bold mt-1 tabular-nums">{uniqueShotCount} 张</div>
              </div>
              <div className="h-10 w-10 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                <Images className="h-5 w-5" />
              </div>
            </button>
            <button
              onClick={() => setTab("qc_audio")}
              className="studio-surface rounded-2xl p-4 text-left hover:border-[var(--border-strong)] transition flex items-center justify-between cursor-pointer"
            >
              <div>
                <div className="text-[11px] font-medium text-[var(--text-muted)]">全片接触表 & 逐镜配音</div>
                <div className="text-lg font-bold mt-1 tabular-nums">
                  {uniqueSheetCount} 接触表 · {uniqueAudioCount} 配音
                </div>
              </div>
              <div className="h-10 w-10 rounded-xl bg-emerald-500/12 text-emerald-500 flex items-center justify-center">
                <Mic className="h-5 w-5" />
              </div>
            </button>
            <button
              onClick={() => setTab("docs")}
              className="studio-surface rounded-2xl p-4 text-left hover:border-[var(--border-strong)] transition flex items-center justify-between cursor-pointer"
            >
              <div>
                <div className="text-[11px] font-medium text-[var(--text-muted)]">B 站发布包 / 口播稿 / 分镜</div>
                <div className="text-lg font-bold mt-1 tabular-nums">{ep.doc_keys.length} 份文稿</div>
              </div>
              <div className="h-10 w-10 rounded-xl bg-indigo-500/12 text-indigo-500 flex items-center justify-center">
                <FileText className="h-5 w-5" />
              </div>
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: Shot Storyboard Review */}
      {tab === "shots" && (
        <AssetGrid
          assets={buckets.shotImages}
          enableToolbar={true}
          shotMetaMap={shotMetaMap}
          emptyText="没有符合筛选条件的镜头插画。"
          onToast={onToast}
          onChanged={async () => {
            await load();
            onListRefresh();
          }}
        />
      )}

      {/* TAB 3: QC & Audio */}
      {tab === "qc_audio" && (
        <div className="space-y-4">
          <CollapsibleSection
            title="全片 QC 接触表与样片关键帧"
            count={uniqueSheetCount}
            badge="每 2 秒一帧"
            defaultOpen={true}
          >
            <AssetGrid
              assets={buckets.qcSheets}
              emptyText="暂无 QC 接触表。"
              onToast={onToast}
              onChanged={async () => {
                await load();
                onListRefresh();
              }}
            />
          </CollapsibleSection>

          <CollapsibleSection
            title="逐镜配音条"
            count={uniqueAudioCount}
            badge="紧凑试听"
            defaultOpen={false}
          >
            <AudioList assets={buckets.audios} shotMetaMap={shotMetaMap} />
          </CollapsibleSection>

          <CollapsibleSection title="单镜中点帧截图" count={uniqueFrameCount} defaultOpen={false}>
            <AssetGrid
              assets={buckets.qcFrames}
              compact={true}
              emptyText="暂无单镜中点帧。"
              onToast={onToast}
              onChanged={async () => {
                await load();
                onListRefresh();
              }}
            />
          </CollapsibleSection>

          {buckets.others.length > 0 && (
            <CollapsibleSection title="其他附件" count={buckets.others.length} defaultOpen={false}>
              <AssetGrid
                assets={buckets.others}
                compact={true}
                onToast={onToast}
                onChanged={async () => {
                  await load();
                  onListRefresh();
                }}
              />
            </CollapsibleSection>
          )}
        </div>
      )}

      {/* TAB 4: Publish Kit & Docs Studio */}
      {tab === "docs" && (
        <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
          <div className="studio-surface rounded-2xl p-3 space-y-3 h-fit">
            {DOC_GROUPS.map((grp) => (
              <div key={grp.title} className="space-y-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] px-2">
                  {grp.title}
                </div>
                {grp.keys.map((k) => {
                  const exists = Boolean(ep.docs?.[k]);
                  return (
                    <button
                      key={k}
                      onClick={() => switchDoc(k)}
                      className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-mono transition cursor-pointer ${
                        selectedDoc === k
                          ? "bg-[var(--text-primary)] text-[var(--bg-surface)] font-semibold"
                          : "hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="truncate">{k}</span>
                      {exists && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                            selectedDoc === k ? "bg-amber-400" : "bg-emerald-500"
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}

            {extraDocKeys.length > 0 && (
              <div className="space-y-1 pt-2 border-t border-[var(--border)]">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)] px-2">
                  生成物 / 自定义
                </div>
                {extraDocKeys.map((k) => (
                  <button
                    key={k}
                    onClick={() => switchDoc(k)}
                    className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-mono transition cursor-pointer ${
                      selectedDoc === k
                        ? "bg-[var(--text-primary)] text-[var(--bg-surface)] font-semibold"
                        : "hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                    }`}
                  >
                    <span className="truncate">{k}</span>
                    <span className="h-1.5 w-1.5 rounded-full shrink-0 bg-emerald-500" />
                  </button>
                ))}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newDocName.trim()) return;
                switchDoc(newDocName.trim());
                setNewDocName("");
              }}
              className="pt-2 border-t border-[var(--border)] flex gap-1"
            >
              <input
                type="text"
                value={newDocName}
                onChange={(e) => setNewDocName(e.target.value)}
                placeholder="新增文件名..."
                className="studio-input flex-1 min-w-0 rounded-lg px-2 py-1 text-[11px] font-mono"
              />
              <button
                type="submit"
                className="rounded-lg studio-subtle px-2 hover:border-[var(--border-strong)] cursor-pointer"
                title="新建文稿"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>

          <div className="studio-surface rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
              <div className="font-mono text-xs font-bold">{selectedDoc}</div>
              <div className="flex flex-wrap items-center gap-2">
                {selectedDoc.endsWith(".md") && (
                  <div className="inline-flex rounded-lg studio-subtle p-0.5 text-[11px]">
                    <button
                      onClick={() => setDocMode("preview")}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                        docMode === "preview"
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      <Eye className="h-3 w-3" />
                      阅读模式
                    </button>
                    <button
                      onClick={() => setDocMode("edit")}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                        docMode === "edit"
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      <Code2 className="h-3 w-3" />
                      源码编辑
                    </button>
                  </div>
                )}

                <button
                  onClick={() => {
                    navigator.clipboard.writeText(docDraft);
                    onToast("success", `已复制 ${selectedDoc} 全文`);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg studio-surface hover:border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold cursor-pointer"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" />
                  复制全文
                </button>
                {docMode === "edit" && (
                  <button
                    disabled={saving}
                    onClick={() =>
                      updatePatch({ docs: { [selectedDoc]: docDraft } }, `已保存 ${selectedDoc}`)
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    保存
                  </button>
                )}
              </div>
            </div>

            {selectedDoc.endsWith(".md") && docMode === "preview" ? (
              <MarkdownViewer
                content={docDraft}
                sectionCopyable={selectedDoc === "publish/bilibili.md"}
                onCopy={(label) => onToast("success", `已复制「${label}」`)}
              />
            ) : (
              <textarea
                rows={24}
                value={docDraft}
                onChange={(e) => setDocDraft(e.target.value)}
                placeholder={`在此编辑 ${selectedDoc}...`}
                className="studio-input w-full rounded-xl p-3.5 font-mono text-xs leading-relaxed"
              />
            )}
          </div>
        </div>
      )}

      {/* TAB 5: Pipeline Stage, Handoff & Activity */}
      {tab === "handoff" && (
        <div className="space-y-4">
          <div className="studio-surface rounded-2xl p-4 space-y-3">
            <div className="text-xs font-bold">流水线阶段（点击切换当前进度）</div>
            <div className="grid gap-1.5 grid-cols-2 sm:grid-cols-5">
              {stages.map((s) => {
                const active = ep.stage === s.stage;
                const done = ep.stage > s.stage;
                return (
                  <button
                    key={s.stage}
                    disabled={saving}
                    onClick={() =>
                      updatePatch({ stage: s.stage, checkpoint_no: s.checkpoint }, `已切换至阶段 ${s.stage}`)
                    }
                    className={`rounded-xl px-3 py-2 text-left text-[11px] border transition cursor-pointer ${
                      active
                        ? "bg-[var(--text-primary)] text-[var(--bg-surface)] border-transparent font-semibold"
                        : done
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25"
                        : "studio-subtle text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <div className="font-mono text-[10px] opacity-70">
                      STAGE {s.stage}
                      {s.checkpoint ? ` · ⏸${s.checkpoint}` : ""}
                    </div>
                    <div className="truncate mt-0.5">{s.name}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="studio-surface rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold">交接说明（HANDOFF.md）</h3>
                <button
                  disabled={saving}
                  onClick={() => updatePatch({ handoff_md: handoffDraft }, "交接说明已保存")}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-white cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  保存
                </button>
              </div>
              <textarea
                rows={16}
                value={handoffDraft}
                onChange={(e) => setHandoffDraft(e.target.value)}
                placeholder="记录当前进展与下任 Agent 接力要点..."
                className="studio-input w-full rounded-xl p-3 font-mono text-xs leading-relaxed"
              />
            </div>

            <div className="studio-surface rounded-2xl p-4 space-y-3">
              <h3 className="text-xs font-bold">接力与审片流水</h3>
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {activity.length === 0 ? (
                  <div className="text-xs text-[var(--text-muted)] py-8 text-center">暂无记录。</div>
                ) : (
                  activity.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-xl studio-subtle px-3 py-2.5 text-xs space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{log.actor}</span>
                        <span className="text-[10px] font-mono text-[var(--text-muted)]">
                          {formatTime(log.created_at)}
                        </span>
                      </div>
                      <div className="text-[var(--text-secondary)]">{log.summary}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <DropUploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        scope="episode"
        seriesId={ep.series_id}
        episodeId={ep.id}
        defaultPrefix="public/assets/shots/"
        onUploaded={async () => {
          await load();
          onListRefresh();
          onToast("success", "素材上传完成");
        }}
      />
    </div>
  );
}
