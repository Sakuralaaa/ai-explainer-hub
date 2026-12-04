import { useState } from "react";
import { ChevronDown, Copy, Download, Pencil, Trash2 } from "lucide-react";
import type { Episode } from "../../lib/types";
import { api, exportZipUrl } from "../../lib/api";
import { copyText } from "../../lib/format";
import { nudgeLive } from "../../lib/live";
import { navigate, paths } from "../../lib/router";
import { useToast } from "../../lib/toast";
import { Button, buttonClass } from "../../ui/Button";
import { TypeToConfirmModal } from "../../components/ManageDialogs";

/** Rarely needed actions, folded away by default. */
export function MoreActions({ ep, onChanged, onEdit }: { ep: Episode; onChanged: () => void; onEdit: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function setStatus(status: "published" | "working") {
    try {
      await api.patchEpisode(ep.id, { checkpoint_status: status });
      toast("success", status === "published" ? "已标为已发布" : "已改回制作中");
      nudgeLive();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  async function remove() {
    try {
      await api.deleteEpisode(ep.id);
      toast("success", "已删除");
      nudgeLive();
      navigate(paths.series(ep.series_id), true);
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  const handoff = `请接着做「${ep.title}」（编号 ${ep.id}）：先调用 hub_resume 看当前进度和待办，再按建议继续。`;

  return (
    <div className="border-t border-[var(--border)] pt-4">
      <button onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 text-sm text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer" aria-expanded={open}>
        更多操作 <ChevronDown className={`h-4 w-4 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" icon={<Pencil className="h-4 w-4" />} onClick={onEdit}>
            编辑标题、期数和状态
          </Button>
          <a href={exportZipUrl(ep.id, false)} className={buttonClass("secondary", "sm")}>
            <Download className="h-4 w-4" /> 下载发布包
          </a>
          <a href={exportZipUrl(ep.id, true)} className={buttonClass("secondary", "sm")}>
            <Download className="h-4 w-4" /> 发布包（含成片）
          </a>
          <Button
            size="sm"
            icon={<Copy className="h-4 w-4" />}
            onClick={async () => {
              if (await copyText(handoff)) toast("success", "已复制，发给助手就能接着做");
            }}
          >
            复制给助手的接力话术
          </Button>
          {ep.checkpoint_status !== "published" ? (
            <Button size="sm" onClick={() => setStatus("published")}>
              标为已发布
            </Button>
          ) : (
            <Button size="sm" onClick={() => setStatus("working")}>
              改回制作中
            </Button>
          )}
          <Button size="sm" variant="ghost" className="!text-rose-600" icon={<Trash2 className="h-4 w-4" />} onClick={() => setConfirmDelete(true)}>
            删除这一期
          </Button>
        </div>
      )}
      <TypeToConfirmModal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="删除这一期"
        expected={String(ep.episode_no)}
        prompt={`确认删除，请输入期数 ${ep.episode_no}`}
        confirmLabel="永久删除"
        onConfirm={remove}
      >
        会一并删除第 {ep.episode_no} 期「{ep.title}」的成片、图片、配音、文稿和留言，删除后无法恢复。
      </TypeToConfirmModal>
    </div>
  );
}
