import { useEffect, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import type { CheckpointStatus, Episode, Series } from "../lib/types";
import { api, ApiError } from "../lib/api";
import { STATUS_TEXT } from "../lib/labels";
import { nudgeLive } from "../lib/live";
import { useToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { Input, TextArea } from "../ui/Field";
import { Modal } from "../ui/Modal";

/* ---------- ids: the server wants lowercase letters / digits / - / _, the user never sees them ---------- */

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const rand = () => Math.random().toString(36).slice(2, 6);

export function makeProjectId(name: string, taken: Iterable<string> = []): string {
  const used = new Set(taken);
  let base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (base.length < 2 || !ID_RE.test(base)) base = `p-${Date.now().toString(36)}`;
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
  return id;
}

export function makeEpisodeSlug(no: number, taken: Iterable<string> = []): string {
  const used = new Set(taken);
  const base = `ep-${Math.max(0, Math.floor(no))}`;
  let slug = base;
  while (used.has(slug)) slug = `${base}-${rand()}`;
  return slug;
}

/* ---------- small building blocks ---------- */

function Labeled({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5 text-sm">
      <span className="text-[var(--text-secondary)]">{label}</span>
      {children}
      {hint && <span className="block text-xs text-[var(--text-muted)]">{hint}</span>}
    </label>
  );
}

/** Destructive action that only unlocks after the user types an exact phrase. */
export function TypeToConfirmModal({
  open,
  onClose,
  title,
  children,
  expected,
  prompt,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  expected: string;
  prompt: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setTyped("");
  }, [open]);
  const ok = typed.trim() === expected.trim();

  async function go() {
    if (!ok || busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !busy && onClose()}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="danger" onClick={go} disabled={!ok || busy} icon={<Trash2 className="h-4 w-4" />}>
            {busy ? "正在删除…" : confirmLabel}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <div className="rounded-xl bg-rose-500/[0.08] p-3 text-sm leading-relaxed text-rose-700 ring-1 ring-rose-500/20 dark:text-rose-300">{children}</div>
        <Labeled label={prompt}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={expected} autoFocus autoComplete="off" />
        </Labeled>
      </form>
    </Modal>
  );
}

/* ---------- 项目：新建 / 编辑 ---------- */

export function ProjectFormModal({
  open,
  onClose,
  series,
  takenIds,
  onSaved,
  onDelete,
}: {
  open: boolean;
  onClose: () => void;
  /** Present when editing. */
  series?: Series;
  takenIds?: string[];
  onSaved: (s: Series) => void;
  onDelete?: () => void;
}) {
  const toast = useToast();
  const editing = !!series;
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [style, setStyle] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(series?.name ?? "");
    setDesc(series?.description ?? "");
    setStyle(series?.user_style_md ?? "");
  }, [open, series]);

  async function save() {
    const n = name.trim();
    if (!n) {
      toast("error", "请先填写项目名称");
      return;
    }
    setBusy(true);
    try {
      let saved: Series;
      if (series) {
        saved = await api.patchSeries(series.id, { name: n, description: desc.trim(), user_style_md: style });
        toast("success", "已保存");
      } else {
        const payload = { name: n, description: desc.trim(), user_style_md: style };
        try {
          saved = await api.createSeries({ id: makeProjectId(n, takenIds), ...payload });
        } catch (e) {
          // someone took that id in the meantime: one retry with a random tail
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          saved = await api.createSeries({ id: `${makeProjectId(n, takenIds)}-${rand()}`, ...payload });
        }
        toast("success", "项目已创建");
      }
      nudgeLive();
      onSaved(saved);
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !busy && onClose()}
      title={editing ? "编辑项目" : "新建项目"}
      footer={
        <>
          {editing && onDelete && (
            <Button variant="ghost" className="mr-auto !text-rose-600" icon={<Trash2 className="h-4 w-4" />} onClick={onDelete} disabled={busy}>
              删除项目
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={save} disabled={busy || !name.trim()}>
            {busy ? "正在保存…" : editing ? "保存" : "创建"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Labeled label="项目名称">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="比如：AI 基础课" autoFocus maxLength={80} />
        </Labeled>
        <Labeled label="一句话介绍（可不填）">
          <Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="这个系列讲什么、给谁看" maxLength={200} />
        </Labeled>
        <Labeled label="风格说明（可不填）" hint="画风、配色、语气等，助手做每一期都会照着这个来。">
          <TextArea rows={editing ? 8 : 5} value={style} onChange={(e) => setStyle(e.target.value)} placeholder="比如：暖色调、扁平插画、口播轻松一点" />
        </Labeled>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/* ---------- 分集：新建 / 编辑 ---------- */

const STATUS_OPTIONS = Object.keys(STATUS_TEXT) as CheckpointStatus[];

export function EpisodeFormModal({
  open,
  onClose,
  seriesId,
  episode,
  nextNo = 1,
  takenSlugs,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  seriesId: string;
  /** Present when editing. */
  episode?: Episode;
  nextNo?: number;
  takenSlugs?: string[];
  onSaved: (e: Episode) => void;
}) {
  const toast = useToast();
  const editing = !!episode;
  const [no, setNo] = useState("");
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<CheckpointStatus>("working");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setNo(String(episode?.episode_no ?? nextNo));
    setTitle(episode?.title ?? "");
    setStatus(episode?.checkpoint_status ?? "working");
  }, [open, episode, nextNo]);

  const num = Number(no);
  const numOk = no.trim() !== "" && Number.isInteger(num) && num >= 0 && num <= 99999;

  async function save() {
    if (!numOk) {
      toast("error", "期数请填一个整数");
      return;
    }
    if (!title.trim()) {
      toast("error", "请先填写标题");
      return;
    }
    setBusy(true);
    try {
      let saved: Episode;
      if (episode) {
        const patch: Record<string, unknown> = {};
        if (title.trim() !== episode.title) patch.title = title.trim();
        if (num !== episode.episode_no) patch.episode_no = num;
        if (status !== episode.checkpoint_status) patch.checkpoint_status = status;
        saved = Object.keys(patch).length ? await api.patchEpisode(episode.id, patch) : episode;
        toast("success", "已保存");
      } else {
        const payload = { series_id: seriesId, title: title.trim(), episode_no: num };
        try {
          saved = await api.createEpisode({ ...payload, slug: makeEpisodeSlug(num, takenSlugs) });
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          saved = await api.createEpisode({ ...payload, slug: `ep-${num}-${rand()}` });
        }
        toast("success", `第 ${saved.episode_no} 期已创建`);
      }
      nudgeLive();
      onSaved(saved);
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !busy && onClose()}
      title={editing ? "编辑这一期" : "新建一期"}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={save} disabled={busy || !numOk || !title.trim()}>
            {busy ? "正在保存…" : editing ? "保存" : "创建"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3">
          <Labeled label="第几期">
            <Input type="number" inputMode="numeric" min={0} step={1} value={no} onChange={(e) => setNo(e.target.value)} />
          </Labeled>
          <Labeled label="标题">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="这一期讲什么" autoFocus={!editing} maxLength={120} />
          </Labeled>
        </div>
        {editing && (
          <Labeled label="状态">
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as CheckpointStatus)}
              className="h-10 w-full rounded-xl bg-[var(--bg-surface)] px-3 text-sm ring-1 ring-[var(--border-strong)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {STATUS_TEXT[s]}
                </option>
              ))}
            </select>
          </Labeled>
        )}
        {!editing && <p className="text-xs text-[var(--text-muted)]">创建后可以直接上传成片，也可以交给助手接着做。</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
