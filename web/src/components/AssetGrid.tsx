import { useMemo, useState } from "react";
import {
  Check,
  Download,
  Eye,
  Film,
  History,
  Image as ImageIcon,
  Music,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { api, formatBytes, formatTime } from "../api";
import type { Asset } from "../types";

const CATEGORY_LABELS: Record<string, string> = {
  all: "全部",
  style_anchor: "风格锚点",
  character_sheet: "角色设定",
  character_pose: "姿势库",
  shot_image: "镜头图",
  cover: "封面",
  video: "样片/成片",
  audio: "配音",
  bgm: "BGM",
  qc: "质检图",
  other: "其他",
};

interface Props {
  assets: Asset[];
  scope: "series" | "episode";
  seriesId: string;
  episodeId?: string;
  defaultUploadPrefix: string;
  onChanged: () => Promise<void> | void;
}

export function AssetGrid({
  assets,
  scope,
  seriesId,
  episodeId,
  defaultUploadPrefix,
  onChanged,
}: Props) {
  const [category, setCategory] = useState("all");
  const [lightbox, setLightbox] = useState<Asset | null>(null);
  const [selectedVerMap, setSelectedVerMap] = useState<Record<string, string>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  // Upload state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPath, setUploadPath] = useState("");
  const [uploadCategory, setUploadCategory] = useState("");
  const [uploadShotId, setUploadShotId] = useState("");
  const [uploadPrompt, setUploadPrompt] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  // Group assets by logical_path
  const grouped = useMemo(() => {
    const map = new Map<string, Asset[]>();
    for (const a of assets) {
      const list = map.get(a.logical_path) || [];
      list.push(a);
      map.set(a.logical_path, list);
    }
    const entries = Array.from(map.entries()).map(([path, vers]) => {
      vers.sort((a, b) => b.version - a.version);
      const active = vers.find((v) => v.is_active) || vers[0];
      return { path, versions: vers, active };
    });
    return entries.filter((e) => category === "all" || e.active.category === category);
  }, [assets, category]);

  const presentCategories = useMemo(() => {
    const s = new Set<string>(["all"]);
    for (const a of assets) if (a.is_active) s.add(a.category);
    return Array.from(s);
  }, [assets]);

  async function handleReview(asset: Asset, status: "approved" | "rejected" | "pending", note = "") {
    setBusyId(asset.id);
    setError("");
    try {
      await api.reviewAsset(asset.id, status, note);
      setRejectingId(null);
      setRejectNote("");
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleActivate(asset: Asset) {
    setBusyId(asset.id);
    setError("");
    try {
      await api.activateAsset(asset.id);
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!uploadFile) return;
    setUploading(true);
    setError("");
    try {
      const logical = uploadPath.trim() || `${defaultUploadPrefix}${uploadFile.name}`;
      await api.uploadAsset({
        file: uploadFile,
        scope,
        series_id: seriesId,
        episode_id: episodeId,
        logical_path: logical,
        category: uploadCategory || undefined,
        shot_id: uploadShotId.trim(),
        meta: uploadPrompt.trim() ? { prompt: uploadPrompt.trim() } : undefined,
      });
      setUploadFile(null);
      setUploadPath("");
      setUploadCategory("");
      setUploadShotId("");
      setUploadPrompt("");
      setUploadOpen(false);
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {presentCategories.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                category === cat
                  ? "bg-[#1F2430] text-white"
                  : "bg-white text-[#5B6475] border border-[#E6DCC8] hover:border-[#1F2430]"
              }`}
            >
              {CATEGORY_LABELS[cat] || cat}
            </button>
          ))}
        </div>

        <button
          onClick={() => setUploadOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#FF6B35] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#e85d2a] cursor-pointer"
        >
          <Upload className="h-3.5 w-3.5" />
          上传资产
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {uploadOpen && (
        <form onSubmit={handleUpload} className="card-soft rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold">上传新资产（同路径自动追加版本，永不覆盖旧图）</h4>
            <button type="button" onClick={() => setUploadOpen(false)} className="text-[#5B6475]">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs text-[#5B6475] mb-1">选择文件</label>
              <input
                type="file"
                required
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setUploadFile(f);
                  if (f && !uploadPath) {
                    setUploadPath(`${defaultUploadPrefix}${f.name}`);
                  }
                }}
                className="w-full rounded-lg border border-[#E6DCC8] bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs text-[#5B6475] mb-1">逻辑路径（与本地目录一致）</label>
              <input
                type="text"
                value={uploadPath}
                onChange={(e) => setUploadPath(e.target.value)}
                placeholder={`${defaultUploadPrefix}example.png`}
                className="w-full rounded-lg border border-[#E6DCC8] bg-white px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs text-[#5B6475] mb-1">分类（留空自动识别）</label>
              <select
                value={uploadCategory}
                onChange={(e) => setUploadCategory(e.target.value)}
                className="w-full rounded-lg border border-[#E6DCC8] bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="">自动识别</option>
                {Object.entries(CATEGORY_LABELS)
                  .filter(([k]) => k !== "all")
                  .map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-[#5B6475] mb-1">镜号（可选，如 S04）</label>
              <input
                type="text"
                value={uploadShotId}
                onChange={(e) => setUploadShotId(e.target.value)}
                placeholder="S04"
                className="w-full rounded-lg border border-[#E6DCC8] bg-white px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs text-[#5B6475] mb-1">生成 Prompt / 备注（可选）</label>
            <textarea
              rows={2}
              value={uploadPrompt}
              onChange={(e) => setUploadPrompt(e.target.value)}
              placeholder="记录生图 prompt 或素材说明，方便后续复用保持一致"
              className="w-full rounded-lg border border-[#E6DCC8] bg-white px-2.5 py-1.5 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setUploadOpen(false)}
              className="rounded-lg border border-[#E6DCC8] px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={uploading || !uploadFile}
              className="rounded-lg bg-[#1F2430] px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              {uploading ? "上传中..." : "确认上传"}
            </button>
          </div>
        </form>
      )}

      {grouped.length === 0 ? (
        <div className="card-soft rounded-xl p-10 text-center text-sm text-[#5B6475]">
          暂无资产。可以通过右上角手动上传，或由本地 Agent 运行{" "}
          <code className="rounded bg-[#FFF8EC] px-1.5 py-0.5 text-xs">explainer_hub.py push</code>{" "}
          自动同步上来。
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {grouped.map(({ path, versions, active }) => {
            const chosenId = selectedVerMap[path];
            const current = versions.find((v) => v.id === chosenId) || active;
            const isImg = current.mime_type.startsWith("image/");
            const isVid = current.mime_type.startsWith("video/");
            const isAud = current.mime_type.startsWith("audio/");
            const promptText =
              typeof current.meta?.prompt === "string" ? current.meta.prompt : "";

            return (
              <div
                key={path}
                className={`card-soft rounded-xl overflow-hidden flex flex-col transition ${
                  current.review_status === "rejected"
                    ? "ring-2 ring-red-400"
                    : current.review_status === "approved"
                    ? "ring-1 ring-[#2EC4B6]"
                    : ""
                }`}
              >
                {/* Preview area */}
                <div className="relative h-48 checkerboard flex items-center justify-center overflow-hidden border-b border-[#E6DCC8]">
                  {isImg ? (
                    <img
                      src={current.url}
                      alt={path}
                      onClick={() => setLightbox(current)}
                      className="max-h-full max-w-full object-contain cursor-zoom-in"
                      loading="lazy"
                    />
                  ) : isVid ? (
                    <video
                      src={current.url}
                      controls
                      preload="metadata"
                      className="h-full w-full bg-black object-contain"
                    />
                  ) : isAud ? (
                    <div className="w-full px-4 flex flex-col items-center gap-2">
                      <Music className="h-8 w-8 text-[#FF6B35]" />
                      <audio src={current.url} controls preload="metadata" className="w-full" />
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-[#5B6475] text-xs">
                      <ImageIcon className="h-8 w-8 opacity-40" />
                      <span>{current.mime_type}</span>
                    </div>
                  )}

                  {/* Top badges */}
                  <div className="absolute top-2 left-2 flex flex-wrap gap-1">
                    {current.shot_id && (
                      <span className="rounded bg-[#1F2430]/85 px-1.5 py-0.5 text-[11px] font-mono font-semibold text-white">
                        {current.shot_id}
                      </span>
                    )}
                    <span className="rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-medium text-[#1F2430] border border-[#E6DCC8]">
                      {CATEGORY_LABELS[current.category] || current.category}
                    </span>
                  </div>

                  <div className="absolute top-2 right-2 flex items-center gap-1">
                    {current.review_status === "approved" && (
                      <span className="rounded-full bg-[#2EC4B6] px-2 py-0.5 text-[11px] font-semibold text-white">
                        已通过
                      </span>
                    )}
                    {current.review_status === "rejected" && (
                      <span className="rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-semibold text-white">
                        已打回
                      </span>
                    )}
                    {current.review_status === "pending" && (
                      <span className="rounded-full bg-[#FFBF3C] px-2 py-0.5 text-[11px] font-semibold text-[#1F2430]">
                        待审
                      </span>
                    )}
                  </div>
                </div>

                {/* Metadata & Actions */}
                <div className="p-3 flex-1 flex flex-col gap-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-mono text-[11px] text-[#1F2430] break-all font-medium">
                      {path}
                    </div>
                    <a
                      href={`${current.url}?download=1`}
                      className="shrink-0 text-[#5B6475] hover:text-[#1F2430]"
                      title="下载原文件"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                  </div>

                  {/* Version selector */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#5B6475]">
                    <History className="h-3 w-3" />
                    {versions.map((v) => (
                      <button
                        key={v.id}
                        onClick={() => setSelectedVerMap((m) => ({ ...m, [path]: v.id }))}
                        className={`rounded px-1.5 py-0.5 font-mono transition ${
                          current.id === v.id
                            ? "bg-[#1F2430] text-white"
                            : "bg-[#FFF8EC] text-[#5B6475] hover:bg-[#EFE6D5]"
                        }`}
                      >
                        v{v.version}
                        {v.is_active ? "★" : ""}
                      </button>
                    ))}
                    <span className="ml-auto">{formatBytes(current.size_bytes)}</span>
                  </div>

                  {!current.is_active && (
                    <button
                      disabled={busyId === current.id}
                      onClick={() => handleActivate(current)}
                      className="w-full rounded-lg border border-[#FF6B35] bg-[#FFF8EC] py-1 text-[11px] font-semibold text-[#FF6B35] hover:bg-[#FF6B35] hover:text-white transition"
                    >
                      切换 v{current.version} 为当前生效版本
                    </button>
                  )}

                  {promptText && (
                    <p
                      className="line-clamp-2 rounded bg-[#FFF8EC] p-1.5 text-[11px] text-[#5B6475]"
                      title={promptText}
                    >
                      Prompt: {promptText}
                    </p>
                  )}

                  {current.review_note && (
                    <div className="rounded bg-red-50 border border-red-200 p-1.5 text-[11px] text-red-700">
                      审核意见：{current.review_note}
                    </div>
                  )}

                  {rejectingId === current.id ? (
                    <div className="space-y-1.5 pt-1">
                      <input
                        type="text"
                        value={rejectNote}
                        onChange={(e) => setRejectNote(e.target.value)}
                        placeholder="写明打回原因（如：眼镜画歪了/有乱码字）"
                        className="w-full rounded border border-red-300 bg-white px-2 py-1 text-xs"
                        autoFocus
                      />
                      <div className="flex gap-1.5">
                        <button
                          disabled={busyId === current.id}
                          onClick={() => handleReview(current, "rejected", rejectNote)}
                          className="flex-1 rounded bg-red-600 py-1 text-white font-medium"
                        >
                          确认打回
                        </button>
                        <button
                          onClick={() => {
                            setRejectingId(null);
                            setRejectNote("");
                          }}
                          className="rounded border border-[#E6DCC8] px-2 py-1"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-auto pt-2 flex items-center gap-1.5 border-t border-[#F0E8D8]">
                      <button
                        disabled={busyId === current.id}
                        onClick={() => handleReview(current, "approved")}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[#2EC4B6]/15 py-1.5 text-[11px] font-semibold text-[#178379] hover:bg-[#2EC4B6] hover:text-white transition"
                      >
                        <Check className="h-3.5 w-3.5" />
                        通过
                      </button>
                      <button
                        disabled={busyId === current.id}
                        onClick={() => {
                          setRejectingId(current.id);
                          setRejectNote(current.review_note || "");
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-red-50 py-1.5 text-[11px] font-semibold text-red-600 hover:bg-red-500 hover:text-white transition"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        打回
                      </button>
                      {isImg && (
                        <button
                          onClick={() => setLightbox(current)}
                          className="rounded-lg border border-[#E6DCC8] p-1.5 text-[#5B6475] hover:text-[#1F2430]"
                          title="大图预览"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {isVid && (
                        <a
                          href={current.url}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-lg border border-[#E6DCC8] p-1.5 text-[#5B6475] hover:text-[#1F2430]"
                          title="新标签播放"
                        >
                          <Film className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  )}

                  <div className="text-[10px] text-[#8B93A3] flex justify-between">
                    <span>by {current.created_by}</span>
                    <span>{formatTime(current.created_at)}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Lightbox */}
      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-5xl w-full bg-[#FFFDF7] rounded-2xl overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#E6DCC8]">
              <div className="font-mono text-xs font-semibold">
                {lightbox.logical_path} · v{lightbox.version}
              </div>
              <button onClick={() => setLightbox(null)} className="p-1 text-[#5B6475] hover:text-black">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="checkerboard max-h-[70vh] flex items-center justify-center p-4 overflow-auto">
              <img
                src={lightbox.url}
                alt={lightbox.logical_path}
                className="max-h-[65vh] max-w-full object-contain"
              />
            </div>
            {Object.keys(lightbox.meta || {}).length > 0 && (
              <div className="p-4 bg-[#FFF8EC] border-t border-[#E6DCC8] text-xs max-h-40 overflow-auto">
                <div className="font-semibold mb-1">元数据（Prompt / 参考图 / 参数）</div>
                <pre className="whitespace-pre-wrap font-mono text-[11px] text-[#5B6475]">
                  {JSON.stringify(lightbox.meta, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
