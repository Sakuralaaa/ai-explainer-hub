import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Film, MessageSquarePlus, RotateCcw, Trash2, Upload } from "lucide-react";
import type { AssetGroup, Comment, Episode } from "../../lib/types";
import { api, fileUrl, thumbUrl } from "../../lib/api";
import { displayName, type Chapter } from "../../lib/assets";
import { formatClock } from "../../lib/format";
import { nudgeLive } from "../../lib/live";
import { setQuery } from "../../lib/router";
import { useToast } from "../../lib/toast";
import { friendlyActor } from "../../lib/labels";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { FilterPill } from "../../ui/Chip";
import { TextArea } from "../../ui/Field";
import { Thumb } from "../../ui/Thumb";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

export function Player({
  ep,
  videos,
  cover,
  chapters,
  comments,
  onCommentsChanged,
  initialVideo,
  initialT,
  onOpenCover,
  onUploadFinal,
}: {
  ep: Episode;
  videos: AssetGroup[];
  cover?: AssetGroup;
  chapters: Chapter[];
  comments: Comment[];
  onCommentsChanged: () => void;
  initialVideo?: string | null;
  initialT?: number | null;
  onOpenCover?: () => void;
  /** Shown on the empty player: lets the owner drop in the finished video themselves. */
  onUploadFinal?: () => void;
}) {
  const toast = useToast();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [selectedId, setSelectedId] = useState<string>(() => {
    const all = videos.flatMap((g) => g.versions);
    return all.find((a) => a.id === initialVideo)?.id ?? videos[0]?.active.id ?? "";
  });
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [draft, setDraft] = useState<{ t: number; text: string } | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [busy, setBusy] = useState(false);
  const pendingSeek = useRef<number | null>(initialT ?? null);

  const selectedGroup = videos.find((g) => g.versions.some((v) => v.id === selectedId)) ?? videos[0];
  const selected = selectedGroup?.versions.find((v) => v.id === selectedId) ?? selectedGroup?.active;
  const knownDuration = Number(selected?.meta?.duration_sec) || 0;
  const dur = duration || knownDuration;

  useEffect(() => {
    if (!selected && videos[0]) setSelectedId(videos[0].active.id);
  }, [videos, selected]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed, selectedId]);

  const visibleComments = useMemo(
    () => comments.filter((c) => showResolved || c.status === "open"),
    [comments, showResolved]
  );
  const openCount = comments.filter((c) => c.status === "open").length;
  const activeChapter = useMemo(() => {
    let idx = -1;
    chapters.forEach((c, i) => {
      if (c.seconds <= time + 0.25) idx = i;
    });
    return idx;
  }, [chapters, time]);

  function seek(t: number, play = true) {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, t);
    setTime(v.currentTime);
    if (play) v.play().catch(() => {});
  }

  function pick(id: string) {
    setSelectedId(id);
    setDuration(0);
    setQuery({ v: id === videos[0]?.active.id ? undefined : id });
  }

  function startComment() {
    const v = videoRef.current;
    const t = v ? v.currentTime : 0;
    v?.pause();
    setDraft({ t, text: "" });
  }

  async function submitComment() {
    if (!draft?.text.trim() || !selected) return;
    setBusy(true);
    try {
      await api.addComment(ep.id, {
        t_seconds: draft.t,
        text: draft.text.trim(),
        video_asset_id: selected.id,
        video_label: `${displayName(selected)} 第${selected.version}版`,
      });
      setDraft(null);
      toast("success", "留言已记下，助手会当成返工待办");
      nudgeLive();
      onCommentsChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(c: Comment, status: "open" | "resolved") {
    try {
      await api.patchComment(c.id, { status });
      nudgeLive();
      onCommentsChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  async function remove(c: Comment) {
    if (!window.confirm("删除这条留言？")) return;
    try {
      await api.deleteComment(c.id);
      nudgeLive();
      onCommentsChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  const pct = (t: number) => (dur ? `${Math.min(100, (t / dur) * 100)}%` : "0%");

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
      {/* left: player */}
      <div className="min-w-0 space-y-3">
        <div className="overflow-hidden rounded-2xl bg-black ring-1 ring-[var(--border)]">
          {selected ? (
            <video
              ref={videoRef}
              key={selected.id}
              src={fileUrl(selected.id)}
              poster={cover ? thumbUrl(cover.active.id, 1280) : undefined}
              controls
              playsInline
              preload="metadata"
              className="aspect-video w-full bg-black"
              onLoadedMetadata={(e) => {
                setDuration(e.currentTarget.duration || 0);
                if (pendingSeek.current !== null) {
                  e.currentTarget.currentTime = pendingSeek.current;
                  pendingSeek.current = null;
                }
              }}
              onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            />
          ) : (
            <div className="relative flex aspect-video w-full items-center justify-center">
              {cover && <Thumb id={cover.active.id} alt="封面" width={1280} className="absolute inset-0 h-full w-full opacity-40" />}
              <div className="relative flex flex-col items-center gap-2 px-4 text-center text-white/80">
                <Film className="h-8 w-8" />
                <span className="text-sm">成片还没出来</span>
                {onUploadFinal && (
                  <>
                    <span className="text-xs text-white/60">已经做好了？直接把成片传上来就能在这里播放和留言</span>
                    <button
                      type="button"
                      onClick={onUploadFinal}
                      className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-xl bg-white px-4 text-sm font-medium text-neutral-900 transition hover:bg-white/90 cursor-pointer"
                    >
                      <Upload className="h-4 w-4" /> 上传成片
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {selected && (
          <>
            {/* markers: chapters (ticks) and comments (dots); click to jump */}
            <div
              className="relative h-6 cursor-pointer"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                if (dur) seek(((e.clientX - r.left) / r.width) * dur, false);
              }}
              role="presentation"
            >
              <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--bg-subtle)] ring-1 ring-[var(--border)]">
                <div className="h-full rounded-full bg-[var(--accent)]/60" style={{ width: pct(time) }} />
              </div>
              {chapters.map((c, i) => (
                <span key={`c${i}`} title={`${formatClock(c.seconds)} ${c.label}`} className="absolute top-1/2 h-3 w-px -translate-y-1/2 bg-[var(--text-muted)]" style={{ left: pct(c.seconds) }} />
              ))}
              {comments.map((c) => (
                <button
                  key={c.id}
                  title={`${c.timecode} ${c.text}`}
                  aria-label={`跳到 ${c.timecode} 的留言`}
                  onClick={(e) => {
                    e.stopPropagation();
                    seek(c.t_seconds);
                  }}
                  className={`absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-[var(--bg-app)] cursor-pointer ${
                    c.status === "open" ? "bg-amber-500" : "bg-slate-400"
                  }`}
                  style={{ left: pct(c.t_seconds) }}
                />
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" size="sm" onClick={startComment} icon={<MessageSquarePlus className="h-4 w-4" />}>
                在这里留言
              </Button>
              <span className="font-mono text-xs text-[var(--text-muted)]">
                {formatClock(time)} / {formatClock(dur)}
              </span>
              <select
                aria-label="播放速度"
                value={speed}
                onChange={(e) => setSpeed(Number(e.target.value))}
                className="ml-auto h-8 rounded-lg bg-[var(--bg-surface)] px-2 text-xs ring-1 ring-[var(--border)] sm:hidden"
              >
                {SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {s}倍速
                  </option>
                ))}
              </select>
              <div className="ml-auto hidden items-center gap-1 sm:flex">
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    onClick={() => setSpeed(s)}
                    className={`h-7 rounded-md px-2 text-xs cursor-pointer ${speed === s ? "bg-[var(--text-primary)] text-[var(--bg-surface)]" : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"}`}
                  >
                    {s}倍
                  </button>
                ))}
              </div>
            </div>

            {draft && (
              <Card className="space-y-2 p-3">
                <div className="text-xs text-[var(--text-muted)]">
                  在 <span className="font-mono font-semibold text-[var(--accent)]">{formatClock(draft.t)}</span> 留言
                </div>
                <TextArea
                  autoFocus
                  rows={2}
                  value={draft.text}
                  placeholder="这里哪儿不对？比如：字幕和口播没对上 / 这张图换个角度"
                  onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submitComment();
                    if (e.key === "Escape") setDraft(null);
                  }}
                />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                    取消
                  </Button>
                  <Button size="sm" variant="primary" disabled={busy || !draft.text.trim()} onClick={submitComment}>
                    留言
                  </Button>
                </div>
              </Card>
            )}

            {(videos.length > 1 || (selectedGroup && selectedGroup.versions.length > 1)) && (
              <div className="flex flex-wrap items-center gap-2">
                {videos.map((g) => (
                  <FilterPill key={g.key} active={g === selectedGroup} onClick={() => pick(g.active.id)}>
                    {displayName(g.active)}
                  </FilterPill>
                ))}
                {selectedGroup && selectedGroup.versions.length > 1 && (
                  <select
                    aria-label="版本"
                    value={selected.id}
                    onChange={(e) => pick(e.target.value)}
                    className="h-8 rounded-full bg-[var(--bg-surface)] px-3 text-xs ring-1 ring-[var(--border)]"
                  >
                    {selectedGroup.versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        第 {v.version} 版{v.is_active ? "（在用）" : ""}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* right: cover, chapters, comments */}
      <div className="space-y-4">
        {cover && (
          <button onClick={onOpenCover} className={`group w-full text-left cursor-zoom-in ${selected ? "hidden lg:block" : "block"}`}>
            <div className="aspect-video overflow-hidden rounded-xl ring-1 ring-[var(--border)]">
              <Thumb id={cover.active.id} alt="封面" width={640} className="h-full w-full" />
            </div>
            <div className="mt-1.5 text-xs text-[var(--text-muted)]">封面</div>
          </button>
        )}

        {chapters.length > 0 && (
          <Card className="p-2">
            <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-[var(--text-muted)]">章节</div>
            <ol className="max-h-64 overflow-y-auto">
              {chapters.map((c, i) => (
                <li key={i}>
                  <button
                    onClick={() => seek(c.seconds)}
                    disabled={!selected}
                    className={`flex w-full items-baseline gap-3 rounded-lg px-2 py-1.5 text-left text-sm transition cursor-pointer disabled:cursor-default ${
                      i === activeChapter ? "bg-[var(--accent-soft)] text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                    }`}
                  >
                    <span className="w-12 shrink-0 font-mono text-xs text-[var(--text-muted)]">{formatClock(c.seconds)}</span>
                    <span className="min-w-0 flex-1">{c.label}</span>
                  </button>
                </li>
              ))}
            </ol>
          </Card>
        )}

        <Card className="p-2">
          <div className="flex items-center justify-between px-2 pb-1 pt-1.5">
            <span className="text-xs font-medium text-[var(--text-muted)]">
              我的留言{openCount ? ` · ${openCount} 条待改` : ""}
            </span>
            {comments.length > openCount && (
              <button onClick={() => setShowResolved((s) => !s)} className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer">
                {showResolved ? "只看待改" : "显示已改"}
              </button>
            )}
          </div>
          {visibleComments.length === 0 ? (
            <p className="px-2 pb-3 pt-1 text-sm text-[var(--text-muted)]">看到哪里不满意，点「在这里留言」记下时间点。</p>
          ) : (
            <ul className="max-h-80 space-y-0.5 overflow-y-auto">
              {visibleComments.map((c) => (
                <li key={c.id} className="group rounded-lg px-2 py-1.5 hover:bg-[var(--bg-subtle)]">
                  <div className="flex items-start gap-3">
                    <button onClick={() => seek(c.t_seconds)} disabled={!selected} className="w-12 shrink-0 pt-0.5 text-left font-mono text-xs text-[var(--accent)] hover:underline cursor-pointer">
                      {c.timecode}
                    </button>
                    <div className={`min-w-0 flex-1 text-sm ${c.status === "resolved" ? "text-[var(--text-muted)] line-through" : ""}`}>{c.text}</div>
                    <div className="flex shrink-0 gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                      {c.status === "open" ? (
                        <button title="标记已改" aria-label="标记已改" onClick={() => setStatus(c, "resolved")} className="rounded p-1 text-[var(--text-muted)] hover:text-emerald-600 cursor-pointer">
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <button title="重新打开" aria-label="重新打开" onClick={() => setStatus(c, "open")} className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer">
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button title="删除" aria-label="删除" onClick={() => remove(c)} className="rounded p-1 text-[var(--text-muted)] hover:text-rose-600 cursor-pointer">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {c.status === "resolved" && c.resolve_note && (
                    <div className="mt-0.5 pl-[3.75rem] text-xs text-emerald-700 dark:text-emerald-400">
                      {friendlyActor(c.resolved_by || "")}：{c.resolve_note}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
