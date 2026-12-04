import { useEffect, useMemo, useState } from "react";
import type { Episode } from "../../lib/types";
import { api } from "../../lib/api";
import { DOC_ORDER, docName } from "../../lib/labels";
import { naturalCompare } from "../../lib/format";
import { parseShots } from "../../lib/assets";
import { nudgeLive } from "../../lib/live";
import { useToast } from "../../lib/toast";
import { MarkdownViewer } from "../../components/MarkdownViewer";
import { Button } from "../../ui/Button";
import { Card, Empty } from "../../ui/Card";
import { TextArea } from "../../ui/Field";

function ShotTable({ raw }: { raw: string }) {
  const shots = useMemo(() => Object.entries(parseShots(raw)), [raw]);
  if (!shots.length) return <pre className="whitespace-pre-wrap text-xs">{raw}</pre>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-[var(--text-muted)]">
            <th className="w-20 py-2 pr-3 font-medium">镜头</th>
            <th className="w-28 py-2 pr-3 font-medium">章节</th>
            <th className="py-2 font-medium">口播</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {shots.map(([id, s]) => (
            <tr key={id} className="align-top">
              <td className="py-2 pr-3 font-mono text-xs">{id}</td>
              <td className="py-2 pr-3 text-[var(--text-secondary)]">{s.chapter}</td>
              <td className="py-2 leading-relaxed">{s.narration}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DocsTab({ ep, onChanged }: { ep: Episode; onChanged: () => void }) {
  const toast = useToast();
  const [docs, setDocs] = useState<Record<string, string> | null>(null);
  const [sel, setSel] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    api
      .getDocs(ep.id)
      .then((r) => setDocs(r.docs))
      .catch((e) => toast("error", (e as Error).message));
  }, [ep.id, ep.updated_at]);

  const keys = useMemo(() => {
    const ks = Object.keys(docs || {});
    return ks.sort((a, b) => {
      const ia = DOC_ORDER.indexOf(a);
      const ib = DOC_ORDER.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return naturalCompare(a, b);
    });
  }, [docs]);

  const current = sel && keys.includes(sel) ? sel : keys.find((k) => k === "script.md") ?? keys[0];
  const text = (docs && current && docs[current]) || "";

  async function save() {
    try {
      await api.patchEpisode(ep.id, { docs: { [current]: draft } });
      setDocs({ ...(docs || {}), [current]: draft });
      setEditing(false);
      toast("success", "已保存");
      nudgeLive();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  if (!docs) return <p className="text-sm text-[var(--text-muted)]">正在读取…</p>;
  if (!keys.length) return <Empty>这一期还没有文稿</Empty>;

  return (
    <div className="grid gap-5 md:grid-cols-[200px_minmax(0,1fr)]">
      <nav className="-mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:flex-col md:px-0">
        {keys.map((k) => (
          <button
            key={k}
            onClick={() => {
              setSel(k);
              setEditing(false);
            }}
            className={`shrink-0 rounded-lg px-3 py-2 text-left text-sm transition cursor-pointer ${
              k === current ? "bg-[var(--bg-surface)] font-medium ring-1 ring-[var(--border)]" : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            }`}
          >
            {docName(k)}
          </button>
        ))}
      </nav>
      <Card className="min-w-0 p-5">
        <div className="mb-4 flex items-center justify-between gap-2">
          <h3 className="font-semibold">{docName(current)}</h3>
          {!editing ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(text);
                setEditing(true);
              }}
            >
              编辑
            </Button>
          ) : (
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                取消
              </Button>
              <Button size="sm" variant="primary" onClick={save}>
                保存
              </Button>
            </div>
          )}
        </div>
        {editing ? (
          <TextArea rows={24} value={draft} onChange={(e) => setDraft(e.target.value)} className="font-mono text-xs" />
        ) : current === "shots.json" ? (
          <ShotTable raw={text} />
        ) : current.endsWith(".md") ? (
          <MarkdownViewer content={text} sectionCopyable onCopy={(l) => toast("info", `已复制「${l}」`)} />
        ) : (
          <pre className="overflow-x-auto whitespace-pre-wrap text-xs leading-relaxed">{text}</pre>
        )}
      </Card>
    </div>
  );
}
