import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ClipboardCopy,
  FileText,
  Images,
  Lock,
  MessageSquareWarning,
  Plus,
  RefreshCw,
  Save,
  Send,
  Unlock,
} from "lucide-react";
import { api, formatTime } from "../api";
import type { ActivityLog, CheckpointStatus, Episode, StageMeta } from "../types";
import { AssetGrid } from "./AssetGrid";

const STATUS_META: Record<CheckpointStatus, { label: string; cls: string }> = {
  working: { label: "制作中", cls: "bg-slate-100 text-slate-700 border-slate-300" },
  waiting_review: { label: "待你确认", cls: "bg-[#FFBF3C]/30 text-[#7A5200] border-[#FFBF3C]" },
  approved: { label: "已批准继续", cls: "bg-[#2EC4B6]/20 text-[#126E65] border-[#2EC4B6]" },
  changes_requested: { label: "需修改返工", cls: "bg-red-100 text-red-700 border-red-300" },
  published: { label: "已发布", cls: "bg-emerald-100 text-emerald-800 border-emerald-300" },
};

const CANONICAL_DOCS = [
  "brief.md",
  "research.md",
  "script.md",
  "storyboard.md",
  "shots.json",
  "qc/report.md",
  "publish/bilibili.md",
];

interface Props {
  episodeId: string;
  stages: StageMeta[];
  onBack: () => void;
  onListRefresh: () => void;
}

export function EpisodeView({ episodeId, stages, onBack, onListRefresh }: Props) {
  const [ep, setEp] = useState<Episode | null>(null);
  const [activity, setActivity] = useState<ActivityLog[]>([]);
  const [tab, setTab] = useState<"handoff" | "assets" | "docs">("assets");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");

  // Editable fields
  const [handoffDraft, setHandoffDraft] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [selectedDoc, setSelectedDoc] = useState("script.md");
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
      const targetDoc =
        docs[selectedDoc] !== undefined
          ? selectedDoc
          : available.includes("script.md")
          ? "script.md"
          : available[0] || "script.md";
      setSelectedDoc(targetDoc);
      setDocDraft(docs[targetDoc] || "");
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

  const allDocKeys = useMemo(() => {
    const set = new Set<string>(CANONICAL_DOCS);
    for (const k of Object.keys(ep?.docs || {})) set.add(k);
    return Array.from(set);
  }, [ep]);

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
  const rejectedCount = (ep.assets || []).filter((a) => a.is_active && a.review_status === "rejected").length;

  return (
    <div className="space-y-5">
      {/* Header bar */}
      <div className="card-editorial rounded-2xl p-4 sm:p-5 space-y-4">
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
              <span className="font-mono">{ep.slug}</span>
              {ep.topic && <span>主题：{ep.topic}</span>}
              <span>更新于 {formatTime(ep.updated_at)}</span>
              {ep.locked_by ? (
                <span className="inline-flex items-center gap-1 rounded bg-[#FF6B35]/15 px-2 py-0.5 font-medium text-[#C94819]">
                  <Lock className="h-3 w-3" />
                  正由 {ep.locked_by} 认领
                  <button
                    onClick={forceUnlock}
                    className="ml-1 underline hover:text-black"
                    title="强制释放锁"
                  >
                    解锁
                  </button>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[#2EC4B6]">
                  <Unlock className="h-3 w-3" />
                  空闲，任意 Agent 可接力
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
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

        {/* 10-stage pipeline bar */}
        <div className="flex flex-wrap gap-1.5">
          {stages.map((s) => {
            const active = ep.stage === s.stage;
            const done = ep.stage > s.stage;
            return (
              <button
                key={s.stage}
                disabled={saving}
                onClick={() => updatePatch({ stage: s.stage, checkpoint_no: s.checkpoint }, `已切换至阶段 ${s.stage}`)}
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

        {/* Checkpoint review bar */}
        <div className="rounded-xl bg-[#FFF8EC] border border-[#E6DCC8] p-3 flex flex-col sm:flex-row gap-2.5 sm:items-center">
          <input
            type="text"
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="写下你的审片意见或下一步指示（下一个接力 Agent 会第一时间看到）..."
            className="flex-1 rounded-lg border border-[#E6DCC8] bg-white px-3 py-1.5 text-xs"
          />
          <div className="flex flex-wrap gap-1.5">
            <button
              disabled={saving}
              onClick={() =>
                updatePatch(
                  { checkpoint_status: "approved", checkpoint_note: reviewNote },
                  "已批准通过，Agent 可继续下一阶段"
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
                  "已退回修改，意见已记录"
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

      {/* Sub-navigation tabs */}
      <div className="flex items-center gap-2 border-b border-[#E6DCC8] pb-2">
        <button
          onClick={() => setTab("assets")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === "assets" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
          }`}
        >
          <Images className="h-4 w-4" />
          分集资产审片 ({(ep.assets || []).filter((a) => a.is_active).length})
          {rejectedCount > 0 && (
            <span className="rounded-full bg-red-500 px-1.5 py-0.2 text-[10px] text-white">
              {rejectedCount} 打回
            </span>
          )}
        </button>
        <button
          onClick={() => setTab("docs")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === "docs" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
          }`}
        >
          <FileText className="h-4 w-4" />
          文稿 / 分镜 / 发布包 ({ep.doc_keys.length})
        </button>
        <button
          onClick={() => setTab("handoff")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
            tab === "handoff" ? "bg-[#1F2430] text-white" : "text-[#5B6475] hover:bg-white"
          }`}
        >
          <Save className="h-4 w-4" />
          交接说明 & 接力记录
        </button>
      </div>

      {/* Tab 1: Assets */}
      {tab === "assets" && (
        <AssetGrid
          assets={ep.assets || []}
          scope="episode"
          seriesId={ep.series_id}
          episodeId={ep.id}
          defaultUploadPrefix="public/assets/shots/"
          onChanged={async () => {
            await load();
            onListRefresh();
          }}
        />
      )}

      {/* Tab 2: Docs */}
      {tab === "docs" && (
        <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
          <div className="card-soft rounded-xl p-3 space-y-2 h-fit">
            <div className="text-xs font-semibold text-[#5B6475] px-1">分集文稿</div>
            <div className="space-y-1">
              {allDocKeys.map((k) => {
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
              <div className="font-mono text-xs font-semibold">{selectedDoc}</div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(docDraft);
                    notify("已复制正文到剪贴板");
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E6DCC8] bg-white px-2.5 py-1 text-xs"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" />
                  复制全文
                </button>
                <button
                  disabled={saving}
                  onClick={() =>
                    updatePatch({ docs: { [selectedDoc]: docDraft } }, `已保存 ${selectedDoc}`)
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1F2430] px-3 py-1 text-xs font-semibold text-white"
                >
                  <Save className="h-3.5 w-3.5" />
                  保存
                </button>
              </div>
            </div>
            <textarea
              rows={22}
              value={docDraft}
              onChange={(e) => setDocDraft(e.target.value)}
              placeholder={`在此编辑 ${selectedDoc}，或等待 Agent 同步写入...`}
              className="w-full rounded-xl border border-[#E6DCC8] bg-white p-3 font-mono text-xs leading-relaxed"
            />
          </div>
        </div>
      )}

      {/* Tab 3: Handoff & Activity */}
      {tab === "handoff" && (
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
                保存交接笔记
              </button>
            </div>
            <textarea
              rows={16}
              value={handoffDraft}
              onChange={(e) => setHandoffDraft(e.target.value)}
              placeholder="记录当前做到哪一步、哪些镜头要调整、下次接力从哪开始..."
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
      )}
    </div>
  );
}
