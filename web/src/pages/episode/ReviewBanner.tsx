import { useState } from "react";
import type { Episode, StageMeta } from "../../lib/types";
import { api } from "../../lib/api";
import { nudgeLive } from "../../lib/live";
import { useToast } from "../../lib/toast";
import { Button } from "../../ui/Button";
import { TextArea } from "../../ui/Field";

/** Shown only when the episode waits on the owner, or when the owner asked for changes. */
export function ReviewBanner({
  ep,
  stages,
  openComments,
  rejectedShots,
  onDone,
}: {
  ep: Episode;
  stages: StageMeta[];
  openComments: number;
  rejectedShots: number;
  onDone: () => void;
}) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const stage = stages.find((s) => s.stage === ep.stage);

  async function decide(status: "approved" | "changes_requested" | "waiting_review", checkpoint_note: string, msg: string) {
    setBusy(true);
    try {
      await api.patchEpisode(ep.id, { checkpoint_status: status, checkpoint_note });
      toast("success", msg);
      setAsking(false);
      setNote("");
      nudgeLive();
      onDone();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (ep.checkpoint_status === "changes_requested") {
    return (
      <div className="flex flex-col gap-3 rounded-2xl bg-rose-500/[0.07] p-4 ring-1 ring-rose-500/20 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1 text-sm">
          <div className="font-medium text-rose-700 dark:text-rose-300">你要求返工，助手接手后会照着改</div>
          {ep.checkpoint_note && <div className="mt-1 text-[var(--text-secondary)]">「{ep.checkpoint_note}」</div>}
        </div>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide("waiting_review", "", "已撤回返工要求")}>
          撤回
        </Button>
      </div>
    );
  }

  if (ep.checkpoint_status !== "waiting_review") return null;

  const extra = [openComments ? `${openComments} 条留言` : "", rejectedShots ? `${rejectedShots} 张打回的镜头` : ""].filter(Boolean).join("、");

  return (
    <div className="space-y-3 rounded-2xl bg-amber-500/[0.08] p-4 ring-1 ring-amber-500/25">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1 text-sm">
          <div className="font-medium text-amber-800 dark:text-amber-300">
            等你确认{ep.checkpoint_no ? `（第 ${ep.checkpoint_no} 个确认点）` : ""}：{stage?.name ?? `第 ${ep.stage} 步`}
          </div>
          <div className="mt-0.5 text-[var(--text-secondary)]">
            {extra ? `你已经留了 ${extra}。需要改就点「需要修改」。` : "看完没问题就点「通过」，助手会接着往下做。"}
          </div>
        </div>
        {!asking && (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsking(true)}>
              需要修改
            </Button>
            <Button size="sm" variant="success" disabled={busy} onClick={() => decide("approved", "", "已通过，助手会继续下一步")}>
              通过，继续
            </Button>
          </div>
        )}
      </div>
      {asking && (
        <div className="space-y-2">
          <TextArea
            autoFocus
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={extra ? "补充说明（可不写，时间点留言和打回意见会一并交给助手）" : "哪里要改？"}
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
              取消
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={busy || (!note.trim() && !extra)}
              onClick={() => decide("changes_requested", note.trim() || `请处理${extra}`, "已发回返工")}
            >
              发回返工
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
