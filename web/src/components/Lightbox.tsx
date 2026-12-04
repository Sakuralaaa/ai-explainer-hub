import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, Download, Info, RotateCcw, X } from "lucide-react";
import type { Asset, AssetGroup } from "../lib/types";
import { downloadUrl, fileUrl, thumbUrl } from "../lib/api";
import { displayName, previewKind } from "../lib/assets";
import { stopAudio } from "../lib/audio";
import { formatBytes, formatTime } from "../lib/format";
import { REVIEW_TEXT, REVIEW_TONE, friendlyActor } from "../lib/labels";
import { Button, buttonClass } from "../ui/Button";
import { Chip } from "../ui/Chip";

export interface LightboxProps {
  groups: AssetGroup[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  reviewable?: (g: AssetGroup) => boolean;
  onReview?: (a: Asset, status: "approved" | "rejected" | "pending", note: string) => Promise<void>;
  onActivate?: (a: Asset) => Promise<void>;
  caption?: (g: AssetGroup) => ReactNode;
  name?: (g: AssetGroup) => string;
}

function TextPreview({ asset }: { asset: Asset }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(fileUrl(asset.id), { credentials: "same-origin" })
      .then((r) => (asset.size_bytes > 2_000_000 ? Promise.resolve("文件太大，请下载后查看。") : r.text()))
      .then((t) => alive && setText(t))
      .catch(() => alive && setText("读取失败"));
    return () => {
      alive = false;
    };
  }, [asset.id, asset.size_bytes]);
  return (
    <pre className="max-h-full w-full max-w-3xl overflow-auto whitespace-pre-wrap rounded-xl bg-white/5 p-5 text-left font-mono text-xs leading-relaxed text-white/85">
      {text ?? "正在读取…"}
    </pre>
  );
}

function Preview({ asset, label }: { asset: Asset; label: string }) {
  const kind = previewKind(asset);
  if (kind === "image") {
    return (
      <img
        key={asset.id}
        src={fileUrl(asset.id)}
        alt={label}
        // the cached thumbnail paints instantly while the original loads
        style={{ backgroundImage: `url(${thumbUrl(asset.id, 960)})`, backgroundSize: "contain", backgroundRepeat: "no-repeat", backgroundPosition: "center" }}
        className="max-h-full max-w-full select-none object-contain"
        draggable={false}
      />
    );
  }
  if (kind === "video") return <video key={asset.id} src={fileUrl(asset.id)} controls autoPlay className="max-h-full max-w-full rounded-lg" />;
  if (kind === "audio")
    return (
      <div className="w-full max-w-md space-y-4 text-center text-white/80">
        <div className="text-lg">{label}</div>
        <audio key={asset.id} src={fileUrl(asset.id)} controls autoPlay className="w-full" />
      </div>
    );
  if (kind === "text") return <TextPreview asset={asset} />;
  return (
    <div className="space-y-4 text-center text-white/80">
      <div>这种文件没法直接预览</div>
      <a href={downloadUrl(asset.id)} className={buttonClass("primary", "md")}>
        <Download className="h-4 w-4" /> 下载
      </a>
    </div>
  );
}

export default function Lightbox({ groups, index, onIndex, onClose, reviewable, onReview, onActivate, caption, name }: LightboxProps) {
  const group = groups[index];
  const [verId, setVerId] = useState<string>("");
  const [note, setNote] = useState("");
  const [showInfo, setShowInfo] = useState(false);
  const [busy, setBusy] = useState(false);
  const noteRef = useRef<HTMLInputElement>(null);

  const asset = group?.versions.find((v) => v.id === verId) ?? group?.active;
  const canReview = !!(group && reviewable?.(group) && onReview);
  const label = group ? (name ? name(group) : displayName(group.active)) : "";

  useEffect(() => {
    setVerId("");
    setNote(group?.active.review_note || "");
  }, [group?.key, group?.active.id]);

  useEffect(() => {
    stopAudio();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const go = (d: number) => {
    const n = index + d;
    if (n >= 0 && n < groups.length) onIndex(n);
  };

  async function review(status: "approved" | "rejected" | "pending", advance: boolean) {
    if (!asset || !onReview) return;
    if (status === "rejected" && !note.trim()) {
      noteRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onReview(asset, status, status === "rejected" ? note.trim() : "");
      if (advance && index < groups.length - 1) go(1);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA";
      if (e.key === "Escape") {
        if (typing) (e.target as HTMLElement).blur();
        else onClose();
        return;
      }
      if (typing) {
        if (e.key === "Enter" && canReview) {
          e.preventDefault();
          review("rejected", true);
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "arrowright" || k === "j") go(1);
      else if (k === "arrowleft" || k === "k") go(-1);
      else if (k === "a" && canReview) review("approved", true);
      else if (k === "r" && canReview) {
        e.preventDefault();
        noteRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!group || !asset) return null;

  return createPortal(
    <div className="fixed inset-0 z-[70] flex flex-col bg-neutral-950 text-white lg:flex-row" role="dialog" aria-modal="true" aria-label={label}>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4 sm:p-8">
        <Preview asset={asset} label={label} />
        {index > 0 && (
          <button aria-label="上一个" onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 hover:bg-white/20 cursor-pointer">
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}
        {index < groups.length - 1 && (
          <button aria-label="下一个" onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 hover:bg-white/20 cursor-pointer">
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
        <button aria-label="关闭" onClick={onClose} className="absolute right-3 top-3 rounded-full bg-white/10 p-2 hover:bg-white/20 cursor-pointer">
          <X className="h-5 w-5" />
        </button>
        <div className="absolute left-4 top-4 text-xs text-white/50">
          {index + 1} / {groups.length}
        </div>
      </div>

      <aside className="max-h-[45vh] w-full shrink-0 space-y-5 overflow-y-auto border-t border-white/10 bg-neutral-950 p-5 text-sm lg:max-h-none lg:w-80 lg:border-l lg:border-t-0">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <h2 className="flex-1 truncate text-base font-semibold">{label}</h2>
            {canReview && <Chip tone={REVIEW_TONE[asset.review_status]}>{REVIEW_TEXT[asset.review_status]}</Chip>}
          </div>
          {caption && <div className="text-[13px] leading-relaxed text-white/70">{caption(group)}</div>}
          {asset.review_status === "rejected" && asset.review_note && (
            <p className="rounded-lg bg-rose-500/15 px-3 py-2 text-[13px] text-rose-200">打回意见：{asset.review_note}</p>
          )}
        </div>

        {canReview && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <Button variant="success" size="sm" className="flex-1" disabled={busy} onClick={() => review("approved", true)} icon={<Check className="h-4 w-4" />}>
                通过
              </Button>
              <Button variant="danger" size="sm" className="flex-1" disabled={busy} onClick={() => review("rejected", true)} icon={<X className="h-4 w-4" />}>
                打回
              </Button>
              {asset.review_status !== "pending" && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => review("pending", false)} className="!text-white/70 hover:!bg-white/10" aria-label="撤销">
                  <RotateCcw className="h-4 w-4" />
                </Button>
              )}
            </div>
            <input
              ref={noteRef}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="打回原因（写好后按回车打回）"
              className="h-9 w-full rounded-lg bg-white/10 px-3 text-sm text-white placeholder:text-white/40 focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
            />
            <p className="text-[11px] text-white/40">快捷键：J 下一个 · K 上一个 · A 通过 · R 写原因打回</p>
          </div>
        )}

        <div className="space-y-2">
          <h3 className="text-xs font-medium text-white/50">版本（{group.versions.length}）</h3>
          <ul className="space-y-1">
            {group.versions.map((v) => {
              const showing = v.id === asset.id;
              return (
                <li key={v.id} className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 ${showing ? "bg-white/10" : "hover:bg-white/5"}`}>
                  <button onClick={() => setVerId(v.id)} className="flex-1 text-left cursor-pointer">
                    <span className="font-medium">第 {v.version} 版</span>
                    <span className="ml-2 text-xs text-white/45">{formatTime(v.created_at)}</span>
                  </button>
                  {v.is_active ? (
                    <span className="text-[11px] text-emerald-300">在用</span>
                  ) : (
                    onActivate && (
                      <button onClick={() => onActivate(v)} className="text-[11px] text-white/60 underline-offset-2 hover:text-white hover:underline cursor-pointer">
                        改用这版
                      </button>
                    )
                  )}
                  <a href={downloadUrl(v.id)} aria-label="下载这一版" title="下载这一版" className="text-white/50 hover:text-white">
                    <Download className="h-3.5 w-3.5" />
                  </a>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="flex flex-wrap gap-2">
          <a href={downloadUrl(asset.id)} className={buttonClass("secondary", "sm", "!bg-white/10 !text-white !ring-white/15 hover:!bg-white/15")}>
            <Download className="h-3.5 w-3.5" /> 下载
          </a>
          <Button size="sm" variant="ghost" className="!text-white/60 hover:!bg-white/10 hover:!text-white" onClick={() => setShowInfo((s) => !s)} icon={<Info className="h-3.5 w-3.5" />}>
            文件信息
          </Button>
        </div>
        {showInfo && (
          <dl className="space-y-1.5 rounded-lg bg-white/5 p-3 text-[11px] text-white/60">
            <div className="flex gap-2"><dt className="w-14 shrink-0 text-white/40">位置</dt><dd className="break-all font-mono">{asset.logical_path}</dd></div>
            <div className="flex gap-2"><dt className="w-14 shrink-0 text-white/40">大小</dt><dd>{formatBytes(asset.size_bytes)}</dd></div>
            <div className="flex gap-2"><dt className="w-14 shrink-0 text-white/40">类型</dt><dd className="font-mono">{asset.mime_type}</dd></div>
            <div className="flex gap-2"><dt className="w-14 shrink-0 text-white/40">上传者</dt><dd>{friendlyActor(asset.created_by)}</dd></div>
            <div className="flex gap-2"><dt className="w-14 shrink-0 text-white/40">指纹</dt><dd className="font-mono">{asset.sha256.slice(0, 16)}…</dd></div>
            {typeof asset.meta?.prompt === "string" && asset.meta.prompt && (
              <div className="flex gap-2"><dt className="w-14 shrink-0 text-white/40">提示词</dt><dd className="whitespace-pre-wrap">{asset.meta.prompt}</dd></div>
            )}
          </dl>
        )}
      </aside>
    </div>,
    document.body
  );
}
