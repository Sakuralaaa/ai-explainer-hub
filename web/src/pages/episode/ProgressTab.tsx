import { useEffect, useState } from "react";
import { Check, Lock } from "lucide-react";
import type { ActivityLog, Episode, StageMeta } from "../../lib/types";
import { api } from "../../lib/api";
import { timeAgo, formatTime } from "../../lib/format";
import { friendlyActivity, friendlyActor, STATUS_TEXT } from "../../lib/labels";
import { nudgeLive } from "../../lib/live";
import { useToast } from "../../lib/toast";
import { MarkdownViewer } from "../../components/MarkdownViewer";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";

export function ProgressTab({ ep, stages, onChanged }: { ep: Episode; stages: StageMeta[]; onChanged: () => void }) {
  const toast = useToast();
  const [activity, setActivity] = useState<ActivityLog[] | null>(null);

  useEffect(() => {
    api
      .listActivity(ep.id, 40)
      .then((r) => setActivity(r.activity))
      .catch(() => setActivity([]));
  }, [ep.id, ep.updated_at]);

  async function release() {
    if (!window.confirm(`让 ${friendlyActor(ep.locked_by || "")} 先停下、把这一期放出来？`)) return;
    try {
      await api.releaseEpisode(ep.id);
      toast("info", "已放出，其他助手可以接手了");
      nudgeLive();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
      <Card className="h-fit p-4">
        <div className="mb-3 text-xs font-medium text-[var(--text-muted)]">制作步骤</div>
        <ol className="space-y-0.5">
          {stages.map((s) => {
            const done = s.stage < ep.stage || (s.stage === ep.stage && ep.checkpoint_status === "published");
            const cur = s.stage === ep.stage && ep.checkpoint_status !== "published";
            return (
              <li key={s.stage} className={`flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm ${cur ? "bg-[var(--accent-soft)] font-medium" : ""}`}>
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] ${
                    done ? "bg-emerald-500 text-white" : cur ? "bg-[var(--accent)] text-white" : "bg-[var(--bg-subtle)] text-[var(--text-muted)] ring-1 ring-[var(--border)]"
                  }`}
                >
                  {done ? <Check className="h-3 w-3" /> : s.stage + 1}
                </span>
                <span className={done || cur ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"}>{s.name}</span>
                {cur && <span className="ml-auto text-xs text-[var(--text-muted)]">{STATUS_TEXT[ep.checkpoint_status]}</span>}
              </li>
            );
          })}
        </ol>
      </Card>

      <div className="min-w-0 space-y-6">
        {ep.locked_by && (
          <div className="flex items-center gap-3 rounded-xl bg-[var(--bg-subtle)] px-4 py-3 text-sm">
            <Lock className="h-4 w-4 text-[var(--text-muted)]" />
            <span className="flex-1">
              <b>{friendlyActor(ep.locked_by)}</b> 正在做这一期{ep.lock_expires_at ? `（最晚 ${formatTime(ep.lock_expires_at)} 自动放出）` : ""}
            </span>
            <Button size="sm" variant="ghost" onClick={release}>
              让它停下
            </Button>
          </div>
        )}

        <section>
          <h3 className="mb-2 text-sm font-semibold">交接说明</h3>
          <Card className="p-4">
            {ep.handoff_md.trim() ? <MarkdownViewer content={ep.handoff_md} /> : <p className="text-sm text-[var(--text-muted)]">助手还没写交接说明</p>}
          </Card>
        </section>

        <section>
          <h3 className="mb-2 text-sm font-semibold">最近动态</h3>
          {activity === null ? (
            <p className="text-sm text-[var(--text-muted)]">正在读取…</p>
          ) : activity.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">暂无</p>
          ) : (
            <ul className="space-y-0.5">
              {activity.map((a) => (
                <li key={a.id} className="flex gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-[var(--bg-subtle)]">
                  <span className="w-20 shrink-0 text-xs leading-5 text-[var(--text-muted)]" title={formatTime(a.created_at)}>
                    {timeAgo(a.created_at)}
                  </span>
                  <span className="shrink-0 font-medium">{friendlyActor(a.actor)}</span>
                  <span className="min-w-0 flex-1 text-[var(--text-secondary)]">{friendlyActivity(a.summary)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
