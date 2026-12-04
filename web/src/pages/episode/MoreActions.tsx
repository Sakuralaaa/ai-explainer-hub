import { useState } from "react";
import { ChevronDown, Copy, Download, Trash2 } from "lucide-react";
import type { Episode } from "../../lib/types";
import { api, exportZipUrl } from "../../lib/api";
import { copyText } from "../../lib/format";
import { nudgeLive } from "../../lib/live";
import { navigate, paths } from "../../lib/router";
import { useToast } from "../../lib/toast";
import { Button, buttonClass } from "../../ui/Button";

/** Rarely needed actions, folded away by default. */
export function MoreActions({ ep, onChanged }: { ep: Episode; onChanged: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);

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
    const typed = window.prompt(`删除后素材和记录都会清掉，无法恢复。\n确认删除请输入这一期的期数：${ep.episode_no}`);
    if (typed?.trim() !== String(ep.episode_no)) return;
    try {
      await api.deleteEpisode(ep.id);
      toast("success", "已删除");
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
          <Button size="sm" variant="ghost" className="!text-rose-600" icon={<Trash2 className="h-4 w-4" />} onClick={remove}>
            删除这一期
          </Button>
        </div>
      )}
    </div>
  );
}
