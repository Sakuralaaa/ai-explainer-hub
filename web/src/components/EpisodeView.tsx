import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileText,
  Film,
  Images,
  Lock,
  MessageSquareWarning,
  Mic,
  Plus,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  Unlock,
  Upload,
} from "lucide-react";
import { api, formatBytes, formatTime } from "../api";
import type { ActivityLog, Asset, CheckpointStatus, Episode, StageMeta } from "../types";
import {
  AssetGrid,
  AssetUploadForm,
  AudioList,
  CollapsibleSection,
  naturalCompare,
} from "./AssetGrid";

const STATUS_META: Record<CheckpointStatus, { label: string; cls: string }> = {
  working: { label: "制作中", cls: "bg-slate-100 text-slate-700 border-slate-300" },
  waiting_review: { label: "待你确认", cls: "bg-[#FFBF3C]/35 text-[#7A5200] border-[#FFBF3C]" },
  approved: { label: "已批准继续", cls: "bg-[#2EC4B6]/20 text-[#126E65] border-[#2EC4B6]" },
  changes_requested: { label: "需修改返工", cls: "bg-red-100 text-red-700 border-red-300" },
  published: { label: "已发布", cls: "bg-emerald-100 text-emerald-800 border-emerald-300" },
};

const DOC_GROUPS: { title: string; keys: string[] }[] = [
  { title: "发布与质检", keys: ["publish/bilibili.md", "qc/report.md"] },
  { title: "脚本与分镜", keys: ["script.md", "storyboard.md", "shots.json", "brief.md", "research.md"] },
];

const VIDEO_LABELS: Record<string, { label: string; priority: number }> = {
  "out/final.mp4": { label: "最终成片 (final.mp4)", priority: 1 },
  "out/shots/sample.mp4": { label: "30 秒样片 (sample.mp4)", priority: 2 },
  "out/video.mp4": { label: "原始渲染 (video.mp4)", priority: 3 },
};

const COVER_LABELS: Record<string, { label: string; priority: number }> = {
  "publish/cover.jpg": { label: "B 站发布封面 (JPG)", priority: 1 },
  "out/cover.png": { label: "高清母版 (PNG)", priority: 2 },
  "out/cover-guides.png": { label: "4:3 安全线检查", priority: 3 },
  "public/assets/shots/cover-bg.png": { label: "封面纯背景", priority: 4 },
};

interface Props {
  episodeId: string;
  stages: StageMeta[];
  onBack: () => void;
  onListRefresh: () => void;
}

export function EpisodeView({ episodeId, stages, onBack, onListRefresh }: Props) {
  const [ep, setEp] = useState<Episode | null>(null);
  const [activity, setActivity] = useState<ActivityLog[]>([]);
  const [tab, setTab] = useState<"delivery" | "shots" | "qc_audio" | "docs" | "handoff">("delivery");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");

  // Spotlight selections
  const [selectedVideoPath, setSelectedVideoPath] = useState<string>("");
  const [selectedCoverPath, setSelectedCoverPath] = useState<string>("");
  const [uploadOpen, setUploadOpen] = useState(false);

  // Editable fields
  const [handoffDraft, setHandoffDraft] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [selectedDoc, setSelectedDoc] = useState("publish/bilibili.md");
  const [docDraft, setDocDraft] = useState("");
  const [newDocName, setNewDocName] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [detail, act] = await Promise.all([
        api.getEpisode(episodeId),
        api.listActivity({ episode_id: episodeId, limit: 40 }),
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
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [episodeId]);

  function notify(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(""), 2400);
  }

  // Parse shots.json to map shot_id -> narration for easy review context
  const shotSubtitleMap = useMemo(() => {
    const map: Record<string, string> = {};
    const raw = ep?.docs?.["shots.json"];
    if (!raw) return map;
    try {
      const parsed = JSON.parse(raw);
      for (const s of parsed?.shots || []) {
        if (s?.id && s?.narration) map[String(s.id)] = String(s.narration);
      }
    } catch {
      // ignore invalid json
    }
    return map;
  }, [ep?.docs]);

  // Partition episode assets cleanly by purpose!
  const buckets = useMemo(() => {
    const all = ep?.assets || [];
    const activeOnly = all.filter((a) => a.is_active);

    // 1. Videos (sorted: final.mp4 -> sample.mp4 -> video.mp4 -> others)
    const videos = activeOnly
      .filter((a) => a.mime_type.startsWith("video/") || a.logical_path.endsWith(".mp4"))
      .sort((a, b) => {
        const pa = VIDEO_LABELS[a.logical_path]?.priority ?? 99;
        const pb = VIDEO_LABELS[b.logical_path]?.priority ?? 99;
        return pa - pb || naturalCompare(a.logical_path, b.logical_path);
      });

    // 2. Covers (sorted: publish/cover.jpg -> out/cover.png -> out/cover-guides.png -> cover-bg.png)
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

    // 3. Subtitles (.srt)
    const subtitles = activeOnly.filter((a) => a.logical_path.endsWith(".srt"));

    // 4. Shot illustrations (keep all versions so user can switch v1/v2!)
    const shotImages = all.filter(
      (a) =>
        (a.logical_path.startsWith("public/assets/shots/") ||
          a.logical_path.startsWith("public/assets/characters/")) &&
        a.logical_path !== "public/assets/shots/cover-bg.png"
    );

    // 5. QC contact sheets & previews
    const qcSheets = all.filter(
      (a) =>
        a.logical_path.startsWith("qc/sheet_") ||
        a.logical_path.startsWith("qc/preview-")
    );

    // 6. QC per-shot midframes & single-shot renders
    const qcFrames = all.filter(
      (a) =>
        a.logical_path.startsWith("qc/frames/") ||
        (a.logical_path.startsWith("out/shots/") && a.mime_type.startsWith("image/"))
    );

    // 7. Voice audio clips
    const audios = all.filter(
      (a) => a.logical_path.startsWith("audio/") || a.mime_type.startsWith("audio/")
    );

    // 8. Anything else not covered above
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

  // Keep selected video/cover valid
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
  }

  async function updatePatch(patch: Record<string, unknown>, msg: string) {
    if (!ep) return;
    setSaving(true);
    setError("");
    try {
      await api.patchEpisode(ep.id, patch);
      await load();
      onListRefresh();
      notify(msg);
    } catch (e) {
      setError((e as Error).message);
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
      notify("已释放认领锁");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (loading && !ep) {
    return <div className="p-8 text-sm text-[#5B6475]">加载分集数据中...</div>;
  }
  if (!ep) {
    return (
      <div className="p-8 space-y-3">
        <div className="text-sm text-red-600">{error || "未找到分集"}</div>
        <button onClick={onBack} className="text-xs underline">
          返回列表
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
      {/* Compact Header Card */}
      <div className="card-editorial rounded-2xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <button
              onClick={onBack}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#5B6475] hover:text-[#1F2430]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回分集列表
            </button>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-[#FFBF3C] px-2 py-0.5 text-xs font-mono font-bold text-[#1F2430]">
                EP{String(ep.episode_no).padStart(2, "0")}
              </span>
              <h2 className="text-lg sm:text-xl font-bold">{ep.title}</h2>
              <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${st.cls}`}>
                {st.label}
                {ep.checkpoint_no ? ` · 确认点 ${ep.checkpoint_no}` : ""}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-[#5B6475]">
              <span>阶段 {ep.stage}/9</span>
              {ep.topic && <span>· 主题：{ep.topic}</span>}
              <span>· 更新于 {formatTime(ep.updated_at)}</span>
              {ep.locked_by ? (
                <span className="inline-flex items-center gap-1 rounded bg-[#FF6B35]/15 px-2 py-0.5 font-medium text-[#C94819]">
                  <Lock className="h-3 w-3" />
                  正由 {ep.locked_by} 认领
                  <button onClick={forceUnlock} className="ml-1 underline hover:text-black">
                    解锁
                  </button>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[#2EC4B6]">
                  <Unlock className="h-3 w-3" />
                  空闲，可接力
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setUploadOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#FF6B35] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e55a27]"
            >
              <Upload className="h-3.5 w-3.5" />
              上传素材
            </button>
            <button
              onClick={() => {
                navigator.clipboard.writeText(pullCmd);
                setCopiedCmd(true);
                setTimeout(() => setCopiedCmd(false), 1800);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F2430] bg-white px-3 py-1.5 text-xs font-semibold hover:bg-[#FFF8EC]"
              title={pullCmd}
            >
              {copiedCmd ? <Check className="h-3.5 w-3.5 text-[#2EC4B6]" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
              复制拉取命令
            </button>
            <button
              onClick={load}
              className="rounded-lg border border-[#E6DCC8] bg-white p-1.5 text-[#5B6475] hover:text-[#1F2430]"
              title="刷新"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Review action bar */}
        <div className="rounded-xl bg-[#FFF8EC] border border-[#E6DCC8] p-2.5 flex flex-col sm:flex-row gap-2 sm:items-center">
          <input
            type="text"
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="审片意见或返工说明（下个接力 Agent 会第一时间看到）..."
            className="flex-1 rounded-lg border border-[#E6DCC8] bg-white px-3 py-1.5 text-xs"
          />
          <div className="flex flex-wrap gap-1.5">
            <button
              disabled={saving}
              onClick={() =>
                updatePatch(
                  { checkpoint_status: "approved", checkpoint_note: reviewNote },
                  "已批准通过"
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-[#2EC4B6] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#23a89b]"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              批准通过
            </button>
            <button
              disabled={saving}
              onClick={() =>
                updatePatch(
                  { checkpoint_status: "changes_requested", checkpoint_note: reviewNote },
                  "已退回修改"
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-[#FF6B35] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e55a27]"
            >
              <MessageSquareWarning className="h-3.5 w-3.5" />
              要求修改
            </button>
            <button
              disabled={saving}
              onClick={() =>
                updatePatch(
                  { checkpoint_status: "published", stage: 9, checkpoint_note: reviewNote },
                  "已标为发布完成"
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-[#1F2430] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#32394A]"
            >
              <Send className="h-3.5 w-3.5" />
              标为已发布
            </button>
          </div>
        </div>

        {(error || toast) && (
          <div
            className={`rounded-lg px-3 py-1.5 text-xs ${
              error
                ? "bg-red-50 text-red-700 border border-red-200"
                : "bg-[#2EC4B6]/15 text-[#126E65] border border-[#2EC4B6]/40"
            }`}
          >
            {error || toast}
          </div>
        )}
      </div>

      {uploadOpen && (
        <AssetUploadForm
          scope="episode"
          seriesId={ep.series_id}
          episodeId={ep.id}
          defaultUploadPrefix="public/assets/shots/"
          onUploaded={async () => {
            await load();
            onListRefresh();
          }}
          onClose={() => setUploadOpen(false)}
        />
      )}

      {/* Clean Purpose-Driven Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#E6DCC8] pb-2.5">
        <button
          onClick={() => setTab("delivery")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === "delivery" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
          }`}
        >
          <Film className="h-4 w-4" />
          成片与封面
          {buckets.videos.length > 0 && (
            <span className="rounded-full bg-[#FF6B35] px-1.5 text-[10px] text-white">
              {buckets.videos.length}
            </span>
          )}
        </button>

        <button
          onClick={() => setTab("shots")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === "shots" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
          }`}
        >
          <Images className="h-4 w-4" />
          镜头插画 ({uniqueShotCount})
          {rejectedShots > 0 && (
            <span className="rounded-full bg-red-500 px-1.5 text-[10px] text-white">
              {rejectedShots} 打回
            </span>
          )}
        </button>

        <button
          onClick={() => setTab("qc_audio")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === "qc_audio" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
          }`}
        >
          <Mic className="h-4 w-4" />
          质检与配音 ({uniqueSheetCount + uniqueAudioCount + uniqueFrameCount})
        </button>

        <button
          onClick={() => setTab("docs")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === "docs" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
          }`}
        >
          <FileText className="h-4 w-4" />
          发布包 & 文稿 ({ep.doc_keys.length})
        </button>

        <button
          onClick={() => setTab("handoff")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === "handoff" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
          }`}
        >
          <Save className="h-4 w-4" />
          阶段与交接
        </button>
      </div>

      {/* TAB 1: Delivery Spotlight (Final Video + Cover + Quick Actions) */}
      {tab === "delivery" && (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-[1.45fr_1fr]">
            {/* Left: Main Video Player */}
            <div className="card-editorial rounded-2xl overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-[#E6DCC8] flex flex-wrap items-center justify-between gap-2 bg-[#FFFDF7]">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[#FF6B35]" />
                  <span className="text-sm font-bold">成片 / 样片播放</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {buckets.videos.map((v) => {
                    const meta = VIDEO_LABELS[v.logical_path];
                    const selected = activeVideo?.id === v.id;
                    return (
                      <button
                        key={v.id}
                        onClick={() => setSelectedVideoPath(v.logical_path)}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                          selected
                            ? "bg-[#1F2430] text-white"
                            : "bg-[#FFF8EC] text-[#5B6475] border border-[#E6DCC8] hover:border-[#1F2430]"
                        }`}
                      >
                        {meta ? meta.label : v.logical_path.split("/").pop()}
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeVideo ? (
                <>
                  <div className="bg-black aspect-video flex items-center justify-center">
                    <video
                      key={activeVideo.id}
                      src={activeVideo.url}
                      controls
                      playsInline
                      preload="metadata"
                      poster={activeCover?.url}
                      className="w-full h-full object-contain"
                    />
                  </div>
                  <div className="px-4 py-3 bg-[#FFFDF7] border-t border-[#E6DCC8] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="text-[#5B6475]">
                      <span className="font-mono font-semibold text-[#1F2430]">{activeVideo.logical_path}</span>
                      {" · "}
                      {formatBytes(activeVideo.size_bytes)}
                      {" · v"}
                      {activeVideo.version}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {activeSrt && (
                        <a
                          href={`${activeSrt.url}?download=1`}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#E6DCC8] bg-white px-2.5 py-1.5 text-xs font-semibold hover:border-[#1F2430]"
                        >
                          <Download className="h-3.5 w-3.5" />
                          下载字幕 (.srt)
                        </a>
                      )}
                      <a
                        href={`${activeVideo.url}?download=1`}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#1F2430] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#32394A]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        下载视频
                      </a>
                    </div>
                  </div>
                </>
              ) : (
                <div className="aspect-video flex flex-col items-center justify-center p-8 text-center text-sm text-[#5B6475] bg-[#FFF8EC]">
                  <Film className="h-10 w-10 opacity-30 mb-2" />
                  <div>暂未上传成片或样片</div>
                  <div className="text-xs mt-1">渲染完成后运行 explainer_hub.py push --include-video 即可自动出现在这里</div>
                </div>
              )}
            </div>

            {/* Right: Cover Preview & Publish Shortcuts */}
            <div className="card-editorial rounded-2xl overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-[#E6DCC8] flex flex-wrap items-center justify-between gap-2 bg-[#FFFDF7]">
                <span className="text-sm font-bold">B 站封面</span>
                <div className="flex flex-wrap gap-1">
                  {buckets.covers.map((c) => {
                    const meta = COVER_LABELS[c.logical_path];
                    const selected = activeCover?.id === c.id;
                    return (
                      <button
                        key={c.id}
                        onClick={() => setSelectedCoverPath(c.logical_path)}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition ${
                          selected
                            ? "bg-[#FF6B35] text-white"
                            : "bg-[#FFF8EC] text-[#5B6475] border border-[#E6DCC8]"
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
                  <div className="checkerboard aspect-video flex items-center justify-center overflow-hidden">
                    <img
                      src={activeCover.url}
                      alt={activeCover.logical_path}
                      className="w-full h-full object-contain"
                    />
                  </div>
                  <div className="p-4 bg-[#FFFDF7] border-t border-[#E6DCC8] space-y-3 flex-1 flex flex-col justify-between">
                    <div className="text-xs text-[#5B6475] flex items-center justify-between">
                      <span className="font-mono text-[#1F2430] font-semibold">{activeCover.logical_path}</span>
                      <span>{formatBytes(activeCover.size_bytes)}</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <a
                        href={`${activeCover.url}?download=1`}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[#FF6B35] px-3 py-2 text-xs font-semibold text-white hover:bg-[#e55a27]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        下载当前封面
                      </a>
                      <button
                        onClick={() => {
                          setSelectedDoc("publish/bilibili.md");
                          setDocDraft(ep.docs?.["publish/bilibili.md"] || "");
                          setTab("docs");
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-[#1F2430] bg-white px-3 py-2 text-xs font-semibold hover:bg-[#FFF8EC]"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        看 B 站发布包
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-xs text-[#5B6475]">
                  暂未上传封面图
                </div>
              )}
            </div>
          </div>

          {/* Quick summary cards */}
          <div className="grid gap-3 sm:grid-cols-3">
            <button
              onClick={() => setTab("shots")}
              className="card-soft rounded-xl p-4 text-left hover:border-[#1F2430] transition flex items-center justify-between"
            >
              <div>
                <div className="text-xs text-[#5B6475]">镜头插画（按镜号 S01–S23 排好）</div>
                <div className="text-xl font-black mt-0.5">{uniqueShotCount} 张</div>
              </div>
              <Images className="h-7 w-7 text-[#FF6B35] opacity-80" />
            </button>
            <button
              onClick={() => setTab("qc_audio")}
              className="card-soft rounded-xl p-4 text-left hover:border-[#1F2430] transition flex items-center justify-between"
            >
              <div>
                <div className="text-xs text-[#5B6475]">全片质检接触表 & 配音条</div>
                <div className="text-xl font-black mt-0.5">
                  {uniqueSheetCount} 接触表 · {uniqueAudioCount} 配音
                </div>
              </div>
              <Mic className="h-7 w-7 text-[#2EC4B6] opacity-80" />
            </button>
            <button
              onClick={() => setTab("docs")}
              className="card-soft rounded-xl p-4 text-left hover:border-[#1F2430] transition flex items-center justify-between"
            >
              <div>
                <div className="text-xs text-[#5B6475]">口播稿 / 分镜 / B 站发布包</div>
                <div className="text-xl font-black mt-0.5">{ep.doc_keys.length} 份文稿</div>
              </div>
              <FileText className="h-7 w-7 text-[#FFBF3C]" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: Shot Illustrations Only (Sorted S01 -> S23, with narration caption) */}
      {tab === "shots" && (
        <div className="space-y-3">
          <div className="rounded-xl bg-[#FFFDF7] border border-[#E6DCC8] px-4 py-2.5 text-xs text-[#5B6475] flex flex-wrap items-center justify-between gap-2">
            <span>
              仅展示本集 <strong>{uniqueShotCount}</strong> 张核心镜头插画（按镜号顺序排列，配音与质检图已归类到「质检与配音」）。对任意一张点「打回」写备注，下个 Agent 只会重做那一镜。
            </span>
          </div>
          <AssetGrid
            assets={buckets.shotImages}
            scope="episode"
            seriesId={ep.series_id}
            episodeId={ep.id}
            defaultUploadPrefix="public/assets/shots/"
            shotSubtitleMap={shotSubtitleMap}
            emptyText="本集还没有上传镜头插画。"
            onChanged={async () => {
              await load();
              onListRefresh();
            }}
          />
        </div>
      )}

      {/* TAB 3: QC Contact Sheets + Compact Audio List + Collapsible Shot Midframes */}
      {tab === "qc_audio" && (
        <div className="space-y-4">
          <CollapsibleSection
            title="全片 QC 接触表与样片预览"
            count={uniqueSheetCount}
            badge="每 2 秒一帧"
            defaultOpen={true}
          >
            <AssetGrid
              assets={buckets.qcSheets}
              scope="episode"
              seriesId={ep.series_id}
              episodeId={ep.id}
              defaultUploadPrefix="qc/"
              emptyText="暂无 QC 接触表。"
              onChanged={async () => {
                await load();
                onListRefresh();
              }}
            />
          </CollapsibleSection>

          <CollapsibleSection
            title="逐镜配音条（点击试听）"
            count={uniqueAudioCount}
            badge="紧凑列表"
            defaultOpen={false}
          >
            <AudioList assets={buckets.audios} shotSubtitleMap={shotSubtitleMap} />
          </CollapsibleSection>

          <CollapsibleSection
            title="单镜中点帧截图（QC 自动截取）"
            count={uniqueFrameCount}
            defaultOpen={false}
          >
            <AssetGrid
              assets={buckets.qcFrames}
              scope="episode"
              seriesId={ep.series_id}
              episodeId={ep.id}
              defaultUploadPrefix="qc/frames/"
              compact={true}
              emptyText="暂无单镜中点帧。"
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
                scope="episode"
                seriesId={ep.series_id}
                episodeId={ep.id}
                defaultUploadPrefix="out/"
                compact={true}
                onChanged={async () => {
                  await load();
                  onListRefresh();
                }}
              />
            </CollapsibleSection>
          )}
        </div>
      )}

      {/* TAB 4: Docs & Bilibili Publish Kit */}
      {tab === "docs" && (
        <div className="grid gap-4 lg:grid-cols-[230px_1fr]">
          <div className="card-soft rounded-xl p-3 space-y-3 h-fit">
            {DOC_GROUPS.map((grp) => (
              <div key={grp.title} className="space-y-1">
                <div className="text-[11px] font-bold text-[#5B6475] px-1.5">{grp.title}</div>
                {grp.keys.map((k) => {
                  const exists = Boolean(ep.docs?.[k]);
                  return (
                    <button
                      key={k}
                      onClick={() => switchDoc(k)}
                      className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-mono transition ${
                        selectedDoc === k
                          ? "bg-[#1F2430] text-white"
                          : "hover:bg-[#FFF8EC] text-[#1F2430]"
                      }`}
                    >
                      <span className="truncate">{k}</span>
                      {exists && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                            selectedDoc === k ? "bg-[#FFBF3C]" : "bg-[#2EC4B6]"
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}

            {extraDocKeys.length > 0 && (
              <div className="space-y-1 pt-2 border-t border-[#F0E8D8]">
                <div className="text-[11px] font-bold text-[#5B6475] px-1.5">生成物 / 其他</div>
                {extraDocKeys.map((k) => (
                  <button
                    key={k}
                    onClick={() => switchDoc(k)}
                    className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-mono transition ${
                      selectedDoc === k
                        ? "bg-[#1F2430] text-white"
                        : "hover:bg-[#FFF8EC] text-[#1F2430]"
                    }`}
                  >
                    <span className="truncate">{k}</span>
                    <span className="h-1.5 w-1.5 rounded-full shrink-0 bg-[#2EC4B6]" />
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
              className="pt-2 border-t border-[#F0E8D8] flex gap-1"
            >
              <input
                type="text"
                value={newDocName}
                onChange={(e) => setNewDocName(e.target.value)}
                placeholder="新增文件名..."
                className="flex-1 min-w-0 rounded border border-[#E6DCC8] bg-white px-2 py-1 text-[11px] font-mono"
              />
              <button
                type="submit"
                className="rounded bg-[#FFF8EC] border border-[#E6DCC8] px-1.5 text-[#1F2430]"
                title="新建文稿"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>

          <div className="card-soft rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-xs font-bold">{selectedDoc}</div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(docDraft);
                    notify("已复制全文到剪贴板");
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#1F2430] bg-white px-3 py-1.5 text-xs font-semibold hover:bg-[#FFF8EC]"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" />
                  一键复制全文
                </button>
                <button
                  disabled={saving}
                  onClick={() =>
                    updatePatch({ docs: { [selectedDoc]: docDraft } }, `已保存 ${selectedDoc}`)
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1F2430] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Save className="h-3.5 w-3.5" />
                  保存修改
                </button>
              </div>
            </div>
            <textarea
              rows={24}
              value={docDraft}
              onChange={(e) => setDocDraft(e.target.value)}
              placeholder={`在此编辑 ${selectedDoc}...`}
              className="w-full rounded-xl border border-[#E6DCC8] bg-white p-3.5 font-mono text-xs leading-relaxed"
            />
          </div>
        </div>
      )}

      {/* TAB 5: Stage Progress, Handoff & Activity */}
      {tab === "handoff" && (
        <div className="space-y-4">
          <div className="card-soft rounded-xl p-4 space-y-2.5">
            <div className="text-xs font-bold text-[#5B6475]">流水线阶段切换（点击即可调整当前进度）</div>
            <div className="flex flex-wrap gap-1.5">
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
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium border transition ${
                      active
                        ? "bg-[#1F2430] text-white border-[#1F2430]"
                        : done
                        ? "bg-[#2EC4B6]/15 text-[#126E65] border-[#2EC4B6]/40 hover:border-[#1F2430]"
                        : "bg-white text-[#5B6475] border-[#E6DCC8] hover:border-[#1F2430]"
                    }`}
                  >
                    {s.stage}. {s.name}
                    {s.checkpoint ? ` ⏸${s.checkpoint}` : ""}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card-soft rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">交接说明（HANDOFF.md）</h3>
                <button
                  disabled={saving}
                  onClick={() => updatePatch({ handoff_md: handoffDraft }, "交接说明已保存")}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1F2430] px-3 py-1 text-xs font-semibold text-white"
                >
                  <Save className="h-3.5 w-3.5" />
                  保存
                </button>
              </div>
              <textarea
                rows={16}
                value={handoffDraft}
                onChange={(e) => setHandoffDraft(e.target.value)}
                placeholder="记录当前做到哪一步、下次接力从哪开始..."
                className="w-full rounded-xl border border-[#E6DCC8] bg-white p-3 font-mono text-xs leading-relaxed"
              />
            </div>

            <div className="card-soft rounded-xl p-4 space-y-3">
              <h3 className="text-sm font-bold">接力与审片流水</h3>
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {activity.length === 0 ? (
                  <div className="text-xs text-[#5B6475]">暂无记录。</div>
                ) : (
                  activity.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-lg border border-[#F0E8D8] bg-white px-3 py-2 text-xs space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#1F2430]">{log.actor}</span>
                        <span className="text-[10px] text-[#8B93A3]">{formatTime(log.created_at)}</span>
                      </div>
                      <div className="text-[#5B6475]">{log.summary}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
