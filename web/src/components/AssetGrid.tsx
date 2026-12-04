import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Eye,
  Film,
  History,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Music,
  Search,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { api, formatBytes, formatTime, naturalCompare } from "../api";
import type { Asset } from "../types";

export const CATEGORY_LABELS: Record<string, string> = {
  style_anchor: "风格锚点",
  character_sheet: "角色设定",
  character_pose: "姿势库",
  shot_image: "镜头插画",
  cover: "封面",
  video: "成片/样片",
  audio: "配音",
  bgm: "BGM",
  qc: "质检图",
  other: "其他",
};

export interface AssetGroup {
  path: string;
  versions: Asset[];
  active: Asset;
}

export interface ShotMeta {
  chapter?: string;
  narration?: string;
  component?: string;
  audioUrl?: string;
}

export function groupAssetsByPath(assets: Asset[]): AssetGroup[] {
  const map = new Map<string, Asset[]>();
  for (const a of assets) {
    const list = map.get(a.logical_path) || [];
    list.push(a);
    map.set(a.logical_path, list);
  }
  return Array.from(map.entries())
    .map(([path, vers]) => {
      vers.sort((a, b) => b.version - a.version);
      const active = vers.find((v) => v.is_active) || vers[0];
      return { path, versions: vers, active };
    })
    .sort((a, b) => {
      const ka = a.active.shot_id || a.path;
      const kb = b.active.shot_id || b.path;
      return naturalCompare(ka, kb) || naturalCompare(a.path, b.path);
    });
}

function StatusPill({ status }: { status: Asset["review_status"] }) {
  if (status === "approved") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
        <Check className="h-2.5 w-2.5" />
        已通过
      </span>
    );
  }
  if (status === "rejected") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
        <XCircle className="h-2.5 w-2.5" />
        已打回
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-amber-400/90 px-2 py-0.5 text-[10px] font-semibold text-slate-900 shadow-xs">
      待审
    </span>
  );
}

interface GridProps {
  assets: Asset[];
  onChanged: () => Promise<void> | void;
  onToast?: (kind: "success" | "error" | "info", msg: string) => void;
  emptyText?: string;
  compact?: boolean;
  enableToolbar?: boolean;
  shotMetaMap?: Record<string, ShotMeta>;
}

export function AssetGrid({
  assets,
  onChanged,
  onToast,
  emptyText = "暂无资产。",
  compact = false,
  enableToolbar = false,
  shotMetaMap,
}: GridProps) {
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "approved" | "rejected">("all");
  const [query, setQuery] = useState("");
  const [selectedVerMap, setSelectedVerMap] = useState<Record<string, string>>({});
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const allGroups = useMemo(() => groupAssetsByPath(assets), [assets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allGroups.filter(({ path, active }) => {
      if (statusFilter !== "all" && active.review_status !== statusFilter) return false;
      if (!q) return true;
      const meta = active.shot_id ? shotMetaMap?.[active.shot_id] : undefined;
      return (
        path.toLowerCase().includes(q) ||
        active.shot_id.toLowerCase().includes(q) ||
        (meta?.narration || "").toLowerCase().includes(q) ||
        (meta?.chapter || "").toLowerCase().includes(q)
      );
    });
  }, [allGroups, statusFilter, query, shotMetaMap]);

  const currentLightboxGroup = lightboxIdx !== null ? filtered[lightboxIdx] : null;
  const currentLightboxAsset = currentLightboxGroup
    ? currentLightboxGroup.versions.find((v) => v.id === selectedVerMap[currentLightboxGroup.path]) ||
      currentLightboxGroup.active
    : null;

  // Keyboard shortcuts inside Pro Lightbox
  useEffect(() => {
    if (lightboxIdx === null) return;
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Escape") {
        setLightboxIdx(null);
        setCompareMode(false);
      } else if (e.key === "ArrowLeft") {
        setLightboxIdx((i) => (i !== null && i > 0 ? i - 1 : i));
        setCompareMode(false);
      } else if (e.key === "ArrowRight") {
        setLightboxIdx((i) => (i !== null && i < filtered.length - 1 ? i + 1 : i));
        setCompareMode(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxIdx, filtered.length]);

  async function handleReview(asset: Asset, status: "approved" | "rejected" | "pending", note = "") {
    setBusyId(asset.id);
    try {
      await api.reviewAsset(asset.id, status, note);
      setRejectingId(null);
      setRejectNote("");
      await onChanged();
      onToast?.(
        "success",
        status === "approved"
          ? `已通过 ${asset.logical_path.split("/").pop()}`
          : status === "rejected"
          ? `已打回 ${asset.logical_path.split("/").pop()}`
          : "已重置审核状态"
      );
    } catch (e) {
      onToast?.("error", (e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleBatchApproveAll() {
    const pendingIds = filtered
      .map((g) => g.active)
      .filter((a) => a.review_status !== "approved")
      .map((a) => a.id);
    if (pendingIds.length === 0) return;
    setBusyId("batch");
    try {
      await api.batchReviewAssets(pendingIds, "approved");
      await onChanged();
      onToast?.("success", `已一键通过 ${pendingIds.length} 项资产`);
    } catch (e) {
      onToast?.("error", (e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleActivate(asset: Asset) {
    setBusyId(asset.id);
    try {
      await api.activateAsset(asset.id);
      await onChanged();
      onToast?.("success", `已切换为 v${asset.version}`);
    } catch (e) {
      onToast?.("error", (e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(asset: Asset) {
    setBusyId(asset.id);
    try {
      await api.deleteAsset(asset.id);
      setConfirmDeleteId(null);
      setLightboxIdx(null);
      await onChanged();
      onToast?.("info", `已删除 ${asset.logical_path.split("/").pop()} (v${asset.version})`);
    } catch (e) {
      onToast?.("error", (e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  const pendingOrRejectedCount = filtered.filter((g) => g.active.review_status !== "approved").length;

  return (
    <div className="space-y-3">
      {enableToolbar && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Status filter pills */}
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ["all", `全部 (${allGroups.length})`],
                ["pending", `待审 (${allGroups.filter((g) => g.active.review_status === "pending").length})`],
                ["approved", `已通过 (${allGroups.filter((g) => g.active.review_status === "approved").length})`],
                ["rejected", `已打回 (${allGroups.filter((g) => g.active.review_status === "rejected").length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setStatusFilter(key)}
                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                  statusFilter === key
                    ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                    : "studio-surface text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Search */}
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜镜号或口播词..."
                className="studio-input rounded-lg pl-8 pr-3 py-1.5 text-xs w-44"
              />
            </div>

            {pendingOrRejectedCount > 0 && (
              <button
                disabled={busyId === "batch"}
                onClick={handleBatchApproveAll}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/12 border border-emerald-500/25 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500 hover:text-white transition cursor-pointer"
              >
                <Check className="h-3.5 w-3.5" />
                全部通过 ({pendingOrRejectedCount})
              </button>
            )}

            {/* Grid / Storyboard List switch */}
            <div className="inline-flex rounded-lg studio-surface p-0.5">
              <button
                onClick={() => setViewMode("grid")}
                className={`rounded-md p-1.5 transition cursor-pointer ${
                  viewMode === "grid"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title="画廊视图"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setViewMode("list")}
                className={`rounded-md p-1.5 transition cursor-pointer ${
                  viewMode === "list"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
                title="分镜对照视图"
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="studio-surface rounded-xl p-10 text-center text-xs text-[var(--text-muted)]">
          {emptyText}
        </div>
      ) : viewMode === "list" && enableToolbar ? (
        /* Storyboard Table View: Image + Narration + Inline Audio + Review */
        <div className="studio-surface rounded-2xl divide-y divide-[var(--border)] overflow-hidden">
          {filtered.map(({ path, versions, active }, idx) => {
            const current = versions.find((v) => v.id === selectedVerMap[path]) || active;
            const fileName = path.split("/").pop() || path;
            const meta = current.shot_id ? shotMetaMap?.[current.shot_id] : undefined;
            const promptText = typeof current.meta?.prompt === "string" ? current.meta.prompt : "";

            return (
              <div
                key={path}
                className="p-3.5 flex flex-col md:flex-row gap-4 items-start md:items-center hover:bg-[var(--bg-subtle)]/40 transition"
              >
                <div
                  onClick={() => setLightboxIdx(idx)}
                  className="relative w-full md:w-52 aspect-video rounded-xl overflow-hidden checkerboard border border-[var(--border)] shrink-0 cursor-zoom-in group"
                >
                  <img
                    src={current.url}
                    alt={fileName}
                    className="w-full h-full object-contain"
                    loading="lazy"
                  />
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition flex items-center justify-center">
                    <Eye className="h-5 w-5 text-white opacity-0 group-hover:opacity-100 transition" />
                  </div>
                  <div className="absolute top-1.5 left-1.5">
                    {current.shot_id && (
                      <span className="rounded-md bg-slate-900/85 px-1.5 py-0.5 text-[10px] font-mono font-bold text-white">
                        {current.shot_id}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold">{fileName}</span>
                    {meta?.chapter && (
                      <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                        {meta.chapter}
                      </span>
                    )}
                    {meta?.component && (
                      <span className="rounded-md bg-indigo-500/10 px-2 py-0.5 text-[10px] font-mono text-indigo-500">
                        {meta.component}
                      </span>
                    )}
                    <StatusPill status={current.review_status} />
                  </div>

                  {meta?.narration && (
                    <p className="text-xs text-[var(--text-primary)] leading-relaxed">“{meta.narration}”</p>
                  )}

                  {promptText && (
                    <p className="text-[11px] text-[var(--text-muted)] line-clamp-1" title={promptText}>
                      Prompt: {promptText}
                    </p>
                  )}

                  {current.review_note && (
                    <div className="text-[11px] text-rose-500 font-medium">
                      打回意见：{current.review_note}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {meta?.audioUrl && (
                      <audio src={meta.audioUrl} controls preload="none" className="h-7 w-52" />
                    )}
                    <div className="flex items-center gap-1 ml-auto">
                      <button
                        disabled={busyId === current.id}
                        onClick={() => handleReview(current, "approved")}
                        className="rounded-lg bg-emerald-500/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500 hover:text-white transition cursor-pointer"
                      >
                        通过
                      </button>
                      <button
                        onClick={() => setLightboxIdx(idx)}
                        className="rounded-lg bg-rose-500/12 px-2.5 py-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500 hover:text-white transition cursor-pointer"
                      >
                        详查 / 打回
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Refined Studio Gallery Grid */
        <div
          className={
            compact
              ? "grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4"
              : "grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
          }
        >
          {filtered.map(({ path, versions, active }, idx) => {
            const chosenId = selectedVerMap[path];
            const current = versions.find((v) => v.id === chosenId) || active;
            const isImg = current.mime_type.startsWith("image/");
            const isVid = current.mime_type.startsWith("video/");
            const isAud = current.mime_type.startsWith("audio/");
            const promptText = typeof current.meta?.prompt === "string" ? current.meta.prompt : "";
            const fileName = path.split("/").pop() || path;
            const meta = current.shot_id ? shotMetaMap?.[current.shot_id] : undefined;

            return (
              <div
                key={path}
                className={`studio-surface rounded-2xl overflow-hidden flex flex-col group transition hover:shadow-md ${
                  current.review_status === "rejected"
                    ? "ring-2 ring-rose-500/70"
                    : current.review_status === "approved"
                    ? "ring-1 ring-emerald-500/35"
                    : ""
                }`}
              >
                {/* Media Frame */}
                <div
                  className={`relative ${
                    compact ? "aspect-video" : "h-52"
                  } checkerboard flex items-center justify-center overflow-hidden border-b border-[var(--border)]`}
                >
                  {isImg ? (
                    <img
                      src={current.url}
                      alt={fileName}
                      onClick={() => setLightboxIdx(idx)}
                      className="max-h-full max-w-full object-contain cursor-zoom-in transition duration-200 group-hover:scale-[1.02]"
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
                      <Music className="h-7 w-7 text-[var(--accent)]" />
                      <audio src={current.url} controls preload="metadata" className="w-full" />
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-[var(--text-muted)] text-xs">
                      <ImageIcon className="h-7 w-7 opacity-40" />
                      <span>{current.mime_type}</span>
                    </div>
                  )}

                  {/* Top-left shot/category badge */}
                  <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                    {current.shot_id && (
                      <span className="rounded-md bg-slate-950/80 backdrop-blur-xs px-2 py-0.5 text-[10px] font-mono font-bold text-white">
                        {current.shot_id}
                      </span>
                    )}
                    {versions.length > 1 && (
                      <span className="rounded-md bg-slate-950/75 backdrop-blur-xs px-1.5 py-0.5 text-[10px] font-mono text-amber-300">
                        {versions.length} 版本
                      </span>
                    )}
                  </div>

                  {/* Top-right review status */}
                  <div className="absolute top-2.5 right-2.5">
                    <StatusPill status={current.review_status} />
                  </div>
                </div>

                {/* Card Footer */}
                <div className="p-3.5 flex-1 flex flex-col gap-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold truncate" title={path}>
                      {fileName}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                        {formatBytes(current.size_bytes)}
                      </span>
                      <a
                        href={`${current.url}?download=1`}
                        className="rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                        title="下载原文件"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>

                  {meta?.narration && !compact && (
                    <p
                      className="line-clamp-2 text-[11px] text-[var(--text-secondary)] leading-relaxed"
                      title={meta.narration}
                    >
                      “{meta.narration}”
                    </p>
                  )}

                  {versions.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1 text-[10px]">
                      <History className="h-3 w-3 text-[var(--text-muted)]" />
                      {versions.map((v) => (
                        <button
                          key={v.id}
                          onClick={() => setSelectedVerMap((m) => ({ ...m, [path]: v.id }))}
                          className={`rounded-md px-1.5 py-0.5 font-mono transition cursor-pointer ${
                            current.id === v.id
                              ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                              : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                          }`}
                        >
                          v{v.version}
                          {v.is_active ? "★" : ""}
                        </button>
                      ))}
                    </div>
                  )}

                  {!current.is_active && (
                    <button
                      disabled={busyId === current.id}
                      onClick={() => handleActivate(current)}
                      className="w-full rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] py-1 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white transition cursor-pointer"
                    >
                      设为当前生效 (v{current.version})
                    </button>
                  )}

                  {promptText && !compact && !meta?.narration && (
                    <p
                      className="line-clamp-2 rounded-lg bg-[var(--bg-subtle)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]"
                      title={promptText}
                    >
                      {promptText}
                    </p>
                  )}

                  {current.review_note && (
                    <div className="rounded-lg bg-rose-500/10 border border-rose-500/25 px-2.5 py-1.5 text-[11px] text-rose-500">
                      打回：{current.review_note}
                    </div>
                  )}

                  {!compact &&
                    (rejectingId === current.id ? (
                      <div className="space-y-1.5 pt-1">
                        <input
                          type="text"
                          value={rejectNote}
                          onChange={(e) => setRejectNote(e.target.value)}
                          placeholder="输入打回原因..."
                          className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleReview(current, "rejected", rejectNote);
                          }}
                        />
                        <div className="flex gap-1.5">
                          <button
                            disabled={busyId === current.id}
                            onClick={() => handleReview(current, "rejected", rejectNote)}
                            className="flex-1 rounded-lg bg-rose-600 py-1 text-[11px] font-semibold text-white cursor-pointer"
                          >
                            确认打回
                          </button>
                          <button
                            onClick={() => {
                              setRejectingId(null);
                              setRejectNote("");
                            }}
                            className="rounded-lg studio-surface px-2.5 py-1 text-[11px]"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-auto pt-2 flex items-center gap-1.5 border-t border-[var(--border)]">
                        <button
                          disabled={busyId === current.id}
                          onClick={() => handleReview(current, "approved")}
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-500/12 py-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500 hover:text-white transition cursor-pointer"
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
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-rose-500/10 py-1.5 text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500 hover:text-white transition cursor-pointer"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          打回
                        </button>
                        {isImg && (
                          <button
                            onClick={() => setLightboxIdx(idx)}
                            className="rounded-lg studio-subtle p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            title="全屏详查"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {isVid && (
                          <a
                            href={current.url}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-lg studio-subtle p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            title="新窗口播放"
                          >
                            <Film className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pro Fullscreen Screening Lightbox */}
      {currentLightboxGroup && currentLightboxAsset && lightboxIdx !== null && (
        <div
          onClick={() => {
            setLightboxIdx(null);
            setCompareMode(false);
          }}
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="studio-elevated rounded-2xl max-w-6xl w-full max-h-[92vh] flex flex-col lg:flex-row overflow-hidden"
          >
            {/* Left Canvas */}
            <div className="flex-1 bg-[#0b0d12] relative flex flex-col min-h-[320px]">
              <div className="px-4 py-2.5 flex items-center justify-between text-xs text-slate-300 border-b border-white/10">
                <div className="flex items-center gap-2 font-mono">
                  <span className="rounded bg-white/10 px-2 py-0.5 text-[11px]">
                    {lightboxIdx + 1} / {filtered.length}
                  </span>
                  <span className="truncate max-w-xs sm:max-w-md">{currentLightboxAsset.logical_path}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {currentLightboxGroup.versions.length >= 2 && (
                    <button
                      onClick={() => setCompareMode((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                        compareMode ? "bg-[var(--accent)] text-white" : "bg-white/10 hover:bg-white/20"
                      }`}
                    >
                      <Columns2 className="h-3.5 w-3.5" />
                      版本对比
                    </button>
                  )}
                  <a
                    href={`${currentLightboxAsset.url}?download=1`}
                    className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[11px]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    原图
                  </a>
                </div>
              </div>

              <div className="flex-1 checkerboard flex items-center justify-center p-4 overflow-auto relative">
                {compareMode && currentLightboxGroup.versions.length >= 2 ? (
                  <div className="grid grid-cols-2 gap-3 w-full h-full items-center">
                    {currentLightboxGroup.versions.slice(0, 2).map((v) => (
                      <div key={v.id} className="flex flex-col items-center gap-1.5">
                        <span className="rounded-full bg-slate-950/80 px-2.5 py-0.5 text-[11px] font-mono text-white">
                          v{v.version} {v.is_active ? "· 生效中" : ""}
                        </span>
                        <img
                          src={v.url}
                          alt={`v${v.version}`}
                          className="max-h-[60vh] max-w-full object-contain rounded-lg"
                        />
                      </div>
                    ))}
                  </div>
                ) : (
                  <img
                    src={currentLightboxAsset.url}
                    alt={currentLightboxAsset.logical_path}
                    className="max-h-[72vh] max-w-full object-contain"
                  />
                )}

                {/* Prev / Next arrows */}
                {lightboxIdx > 0 && (
                  <button
                    onClick={() => {
                      setLightboxIdx((i) => (i !== null ? i - 1 : i));
                      setCompareMode(false);
                    }}
                    className="absolute left-3 top-1/2 -translate-y-1/2 h-10 w-10 rounded-full bg-slate-950/70 hover:bg-slate-950 text-white flex items-center justify-center cursor-pointer"
                    title="上一张 (←)"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                )}
                {lightboxIdx < filtered.length - 1 && (
                  <button
                    onClick={() => {
                      setLightboxIdx((i) => (i !== null ? i + 1 : i));
                      setCompareMode(false);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 h-10 w-10 rounded-full bg-slate-950/70 hover:bg-slate-950 text-white flex items-center justify-center cursor-pointer"
                    title="下一张 (→)"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                )}
              </div>
            </div>

            {/* Right Inspector Panel */}
            <div className="w-full lg:w-80 border-t lg:border-t-0 lg:border-l border-[var(--border)] p-4 flex flex-col gap-3.5 text-xs overflow-y-auto max-h-[42vh] lg:max-h-[92vh]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {currentLightboxAsset.shot_id && (
                    <span className="rounded-md bg-[var(--text-primary)] text-[var(--bg-surface)] px-2 py-0.5 font-mono font-bold text-[11px]">
                      {currentLightboxAsset.shot_id}
                    </span>
                  )}
                  <StatusPill status={currentLightboxAsset.review_status} />
                </div>
                <button
                  onClick={() => {
                    setLightboxIdx(null);
                    setCompareMode(false);
                  }}
                  className="rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Shot narration & audio */}
              {currentLightboxAsset.shot_id && shotMetaMap?.[currentLightboxAsset.shot_id] && (
                <div className="rounded-xl studio-subtle p-3 space-y-2">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    对应口播
                  </div>
                  <p className="text-xs leading-relaxed">
                    “{shotMetaMap[currentLightboxAsset.shot_id].narration}”
                  </p>
                  {shotMetaMap[currentLightboxAsset.shot_id].audioUrl && (
                    <audio
                      src={shotMetaMap[currentLightboxAsset.shot_id].audioUrl}
                      controls
                      className="w-full h-8"
                    />
                  )}
                </div>
              )}

              {/* Version switcher */}
              <div className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  历史版本 ({currentLightboxGroup.versions.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {currentLightboxGroup.versions.map((v) => (
                    <button
                      key={v.id}
                      onClick={() =>
                        setSelectedVerMap((m) => ({ ...m, [currentLightboxGroup.path]: v.id }))
                      }
                      className={`rounded-lg px-2.5 py-1 font-mono text-[11px] transition cursor-pointer ${
                        currentLightboxAsset.id === v.id
                          ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                          : "studio-subtle text-[var(--text-secondary)]"
                      }`}
                    >
                      v{v.version}
                      {v.is_active ? " ★" : ""}
                    </button>
                  ))}
                </div>
                {!currentLightboxAsset.is_active && (
                  <button
                    onClick={() => handleActivate(currentLightboxAsset)}
                    className="w-full mt-1 rounded-lg bg-[var(--accent)] py-1.5 text-white font-semibold cursor-pointer"
                  >
                    将 v{currentLightboxAsset.version} 设为生效版本
                  </button>
                )}
              </div>

              {/* Review actions inside lightbox */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <input
                  type="text"
                  value={rejectNote}
                  onChange={(e) => setRejectNote(e.target.value)}
                  placeholder="审核备注 / 打回修改要求..."
                  className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    disabled={busyId === currentLightboxAsset.id}
                    onClick={() => handleReview(currentLightboxAsset, "approved", rejectNote)}
                    className="rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2 font-semibold text-white inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5" />
                    通过
                  </button>
                  <button
                    disabled={busyId === currentLightboxAsset.id}
                    onClick={() => handleReview(currentLightboxAsset, "rejected", rejectNote)}
                    className="rounded-lg bg-rose-600 hover:bg-rose-500 py-2 font-semibold text-white inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    打回
                  </button>
                </div>
              </div>

              {/* Metadata */}
              {Object.keys(currentLightboxAsset.meta || {}).length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    生图元数据
                  </div>
                  <pre className="rounded-xl studio-subtle p-2.5 text-[10px] font-mono whitespace-pre-wrap text-[var(--text-secondary)] max-h-40 overflow-auto">
                    {JSON.stringify(currentLightboxAsset.meta, null, 2)}
                  </pre>
                </div>
              )}

              <div className="mt-auto pt-3 border-t border-[var(--border)] space-y-2 text-[11px] text-[var(--text-muted)]">
                <div className="flex justify-between">
                  <span>大小 / 上传者</span>
                  <span className="font-mono">
                    {formatBytes(currentLightboxAsset.size_bytes)} · {currentLightboxAsset.created_by}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>时间</span>
                  <span>{formatTime(currentLightboxAsset.created_at)}</span>
                </div>
                <div className="flex justify-between">
                  <span>SHA-256</span>
                  <span className="font-mono">{currentLightboxAsset.sha256.slice(0, 12)}</span>
                </div>

                {confirmDeleteId === currentLightboxAsset.id ? (
                  <div className="flex gap-1.5 pt-1">
                    <button
                      onClick={() => handleDelete(currentLightboxAsset)}
                      className="flex-1 rounded-lg bg-rose-600 py-1.5 text-white font-semibold cursor-pointer"
                    >
                      确认永久删除此版本
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-lg studio-surface px-2.5 py-1.5"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirmDeleteId(currentLightboxAsset.id)}
                    className="w-full inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-rose-500 hover:bg-rose-500/10 transition cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    删除此版本
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Compact single-row audio list */
export function AudioList({
  assets,
  shotMetaMap,
}: {
  assets: Asset[];
  shotMetaMap?: Record<string, ShotMeta>;
}) {
  const groups = useMemo(() => groupAssetsByPath(assets), [assets]);
  if (groups.length === 0) {
    return (
      <div className="studio-surface rounded-xl p-8 text-center text-xs text-[var(--text-muted)]">
        暂无配音文件。
      </div>
    );
  }
  return (
    <div className="studio-surface rounded-2xl divide-y divide-[var(--border)] overflow-hidden">
      {groups.map(({ path, active }) => {
        const name = path.split("/").pop() || path;
        const shotKey = active.shot_id || name.replace(/\.[^.]+$/, "");
        const line = shotMetaMap?.[shotKey]?.narration;
        return (
          <div
            key={path}
            className="flex flex-wrap sm:flex-nowrap items-center gap-3 px-4 py-2.5 hover:bg-[var(--bg-subtle)]/50 transition"
          >
            <span className="shrink-0 rounded-md bg-[var(--text-primary)] text-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-mono font-bold min-w-[54px] text-center">
              {shotKey}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium truncate" title={line || name}>
                {line || name}
              </div>
              <div className="text-[10px] text-[var(--text-muted)] font-mono">
                {name} · {formatBytes(active.size_bytes)} · v{active.version}
              </div>
            </div>
            <audio src={active.url} controls preload="none" className="h-8 w-full sm:w-56 shrink-0" />
            <a
              href={`${active.url}?download=1`}
              className="shrink-0 rounded-lg studio-subtle p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              title="下载音频"
            >
              <Download className="h-3.5 w-3.5" />
            </a>
          </div>
        );
      })}
    </div>
  );
}

/** Refined collapsible section container */
export function CollapsibleSection({
  title,
  count,
  badge,
  defaultOpen = true,
  children,
}: {
  title: string;
  count: number;
  badge?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="space-y-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between rounded-xl studio-surface px-4 py-3 text-left hover:border-[var(--border-strong)] transition cursor-pointer"
      >
        <div className="flex items-center gap-2.5">
          {open ? (
            <ChevronDown className="h-4 w-4 text-[var(--accent)]" />
          ) : (
            <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
          )}
          <span className="text-sm font-semibold">{title}</span>
          <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-mono text-[var(--text-secondary)] tabular-nums">
            {count}
          </span>
          {badge && (
            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
              {badge}
            </span>
          )}
        </div>
        <span className="text-[11px] text-[var(--text-muted)]">{open ? "收起" : "展开"}</span>
      </button>
      {open && <div>{children}</div>}
    </section>
  );
}
