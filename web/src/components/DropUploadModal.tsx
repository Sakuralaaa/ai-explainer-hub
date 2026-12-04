import { useRef, useState } from "react";
import { CheckCircle2, CloudUpload, File as FileIcon, Loader2, Trash2, X } from "lucide-react";
import { api, formatBytes } from "../api";

interface Props {
  open: boolean;
  onClose: () => void;
  scope: "series" | "episode";
  seriesId: string;
  episodeId?: string;
  defaultPrefix: string;
  onUploaded: () => Promise<void> | void;
}

interface QueuedFile {
  file: File;
  logicalPath: string;
  shotId: string;
  status: "ready" | "uploading" | "done" | "error";
  error?: string;
}

function inferShotIdFromName(name: string): string {
  const m = name.match(/^(S\d+[a-z]?)/i);
  return m ? m[1].toUpperCase() : "";
}

export function DropUploadModal({
  open,
  onClose,
  scope,
  seriesId,
  episodeId,
  defaultPrefix,
  onUploaded,
}: Props) {
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [prefix, setPrefix] = useState(defaultPrefix);
  const [prompt, setPrompt] = useState("");
  const [dragging, setDragging] = useState(false);
  const [running, setRunning] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  function addFiles(files: FileList | File[]) {
    const arr = Array.from(files);
    const normPrefix = prefix.endsWith("/") || !prefix ? prefix : `${prefix}/`;
    setQueue((prev) => [
      ...prev,
      ...arr.map((file) => ({
        file,
        logicalPath: `${normPrefix}${file.name}`,
        shotId: scope === "episode" ? inferShotIdFromName(file.name) : "",
        status: "ready" as const,
      })),
    ]);
  }

  async function startUpload() {
    if (queue.length === 0 || running) return;
    setRunning(true);
    let anyDone = false;
    for (let i = 0; i < queue.length; i++) {
      if (queue[i].status === "done") continue;
      setQueue((q) => q.map((item, idx) => (idx === i ? { ...item, status: "uploading" } : item)));
      try {
        await api.uploadAsset({
          file: queue[i].file,
          scope,
          series_id: seriesId,
          episode_id: episodeId,
          logical_path: queue[i].logicalPath,
          shot_id: queue[i].shotId,
          meta: prompt.trim() ? { prompt: prompt.trim() } : undefined,
        });
        anyDone = true;
        setQueue((q) => q.map((item, idx) => (idx === i ? { ...item, status: "done" } : item)));
      } catch (e) {
        setQueue((q) =>
          q.map((item, idx) =>
            idx === i ? { ...item, status: "error", error: (e as Error).message } : item
          )
        );
      }
    }
    setRunning(false);
    if (anyDone) {
      await onUploaded();
    }
  }

  const allDone = queue.length > 0 && queue.every((q) => q.status === "done");

  return (
    <div
      onClick={() => !running && onClose()}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="studio-elevated rounded-2xl max-w-xl w-full max-h-[86vh] flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <div>
            <h3 className="text-sm font-bold">批量上传资产</h3>
            <p className="text-[11px] text-[var(--text-muted)]">
              同路径自动追加版本号（v1 → v2），内容相同自动 SHA-256 去重
            </p>
          </div>
          <button
            disabled={running}
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* Prefix selector */}
          <div className="grid gap-3 sm:grid-cols-2 text-xs">
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                目标目录前缀
              </label>
              <input
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                className="studio-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Prompt / 备注（可选，应用到本批）
              </label>
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="例如：扁平插画风，书房背景"
                className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          {/* Drag-drop zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
            }}
            onClick={() => inputRef.current?.click()}
            className={`rounded-xl border-2 border-dashed p-7 text-center cursor-pointer transition ${
              dragging
                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                : "border-[var(--border-strong)] hover:border-[var(--accent)] bg-[var(--bg-subtle)]/60"
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <CloudUpload className="h-8 w-8 mx-auto text-[var(--accent)] mb-2" />
            <div className="text-xs font-semibold">拖拽多个文件到这里，或点击选择</div>
            <div className="text-[11px] text-[var(--text-muted)] mt-1">
              支持 PNG / JPG / WebP / MP4 / MP3 / SRT（单文件最高 512 MB）
            </div>
          </div>

          {/* File Queue */}
          {queue.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                待上传队列 ({queue.length})
              </div>
              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
                {queue.map((item, idx) => (
                  <div key={idx} className="p-2.5 bg-[var(--bg-surface)] flex items-center gap-2.5 text-xs">
                    <FileIcon className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <input
                        type="text"
                        disabled={running || item.status === "done"}
                        value={item.logicalPath}
                        onChange={(e) =>
                          setQueue((q) =>
                            q.map((x, i) => (i === idx ? { ...x, logicalPath: e.target.value } : x))
                          )
                        }
                        className="studio-input w-full rounded px-2 py-0.5 font-mono text-[11px]"
                      />
                      <div className="flex items-center gap-2 text-[10px] text-[var(--text-muted)]">
                        <span>{formatBytes(item.file.size)}</span>
                        {item.error && <span className="text-rose-500">{item.error}</span>}
                      </div>
                    </div>
                    {item.status === "uploading" && (
                      <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)] shrink-0" />
                    )}
                    {item.status === "done" && (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                    )}
                    {item.status !== "uploading" && item.status !== "done" && (
                      <button
                        onClick={() => setQueue((q) => q.filter((_, i) => i !== idx))}
                        className="p-1 text-[var(--text-muted)] hover:text-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--border)] flex items-center justify-end gap-2 bg-[var(--bg-subtle)]/50">
          <button
            disabled={running}
            onClick={() => {
              setQueue([]);
              onClose();
            }}
            className="rounded-lg px-3.5 py-1.5 text-xs font-medium studio-surface hover:border-[var(--border-strong)]"
          >
            {allDone ? "完成" : "取消"}
          </button>
          {!allDone && (
            <button
              disabled={running || queue.length === 0}
              onClick={startUpload}
              className="rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-40 cursor-pointer"
            >
              {running ? "正在上传..." : `开始上传 (${queue.length})`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
