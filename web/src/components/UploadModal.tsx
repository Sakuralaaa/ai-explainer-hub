import { useRef, useState, type DragEvent } from "react";
import { Upload, X } from "lucide-react";
import { api } from "../lib/api";
import { guessTarget, type UploadTarget } from "../lib/assets";
import { useToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

interface Item {
  file: File;
  target: string;
  state: "ready" | "uploading" | "done" | "error";
  error?: string;
}

export function UploadModal({
  open,
  onClose,
  scope,
  seriesId,
  episodeId,
  targets,
  onUploaded,
  defaultTarget,
  title = "上传素材",
}: {
  open: boolean;
  onClose: () => void;
  scope: "series" | "episode";
  seriesId: string;
  episodeId?: string;
  targets: UploadTarget[];
  onUploaded: () => void;
  /** Preferred category for files that fit it (e.g. 最终成片 when opened from the empty player). */
  defaultTarget?: string;
  title?: string;
}) {
  const toast = useToast();
  const [items, setItems] = useState<Item[]>([]);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  function add(files: FileList | null) {
    if (!files) return;
    const pref = targets.find((t) => t.id === defaultTarget);
    const next = Array.from(files).map<Item>((f) => ({
      file: f,
      target: pref && (!pref.accept || pref.accept(f)) ? pref.id : guessTarget(f, targets).id,
      state: "ready",
    }));
    setItems((xs) => [...xs, ...next]);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDrag(false);
    add(e.dataTransfer.files);
  }

  async function start() {
    setBusy(true);
    let ok = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.state === "done") continue;
      const t = targets.find((x) => x.id === it.target)!;
      setItems((xs) => xs.map((x, j) => (j === i ? { ...x, state: "uploading" } : x)));
      try {
        await api.uploadAsset({
          file: it.file,
          scope,
          series_id: seriesId,
          episode_id: episodeId,
          logical_path: t.path(it.file.name),
          category: t.category,
        });
        ok++;
        setItems((xs) => xs.map((x, j) => (j === i ? { ...x, state: "done" } : x)));
      } catch (e) {
        setItems((xs) => xs.map((x, j) => (j === i ? { ...x, state: "error", error: (e as Error).message } : x)));
      }
    }
    setBusy(false);
    if (ok) {
      toast("success", `已上传 ${ok} 个文件`);
      onUploaded();
    }
  }

  function close() {
    if (busy) return;
    setItems([]);
    onClose();
  }

  const pending = items.filter((i) => i.state !== "done").length;

  return (
    <Modal
      open={open}
      onClose={close}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            {pending === 0 && items.length ? "完成" : "取消"}
          </Button>
          <Button variant="primary" onClick={start} disabled={busy || pending === 0}>
            {busy ? "上传中…" : `上传 ${pending || ""} 个`}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={onDrop}
          onClick={() => input.current?.click()}
          className={`flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-sm transition ${
            drag ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border-strong)] text-[var(--text-muted)]"
          }`}
        >
          <Upload className="h-6 w-6" />
          <span>把文件拖到这里，或点一下选择</span>
          <input ref={input} type="file" multiple hidden onChange={(e) => add(e.target.files)} />
        </div>
        <p className="text-xs text-[var(--text-muted)]">同一类、同名的文件再传一次会变成新版本，旧版本不会丢。</p>

        {items.length > 0 && (
          <ul className="divide-y divide-[var(--border)] rounded-xl ring-1 ring-[var(--border)]">
            {items.map((it, i) => (
              <li key={i} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{it.file.name}</span>
                {it.state === "ready" ? (
                  <select
                    value={it.target}
                    onChange={(e) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)))}
                    className="h-8 rounded-lg bg-[var(--bg-subtle)] px-2 text-xs ring-1 ring-[var(--border)]"
                    aria-label="放到哪一类"
                  >
                    {targets.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span
                    className={`text-xs ${it.state === "done" ? "text-emerald-600" : it.state === "error" ? "text-rose-500" : "text-[var(--text-muted)]"}`}
                    title={it.error}
                  >
                    {it.state === "done" ? "已上传" : it.state === "error" ? "失败" : "上传中…"}
                  </span>
                )}
                {it.state === "ready" && (
                  <button aria-label="移除" onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))} className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer">
                    <X className="h-4 w-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
