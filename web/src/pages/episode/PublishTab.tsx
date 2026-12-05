import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Download, ExternalLink, ImagePlus, RefreshCw, Trash2, TriangleAlert, Wand2 } from "lucide-react";
import type { CoverSlot, Episode, PlatformId, PublishKit, PublishOverview, PublishPlatform } from "../../lib/types";
import { api, downloadUrl } from "../../lib/api";
import { copyText } from "../../lib/format";
import { nudgeLive } from "../../lib/live";
import { useToast } from "../../lib/toast";
import { Button, IconButton, buttonClass } from "../../ui/Button";
import { Card, Skeleton } from "../../ui/Card";
import { Input, TextArea } from "../../ui/Field";
import { Thumb } from "../../ui/Thumb";

const COVER_NOTE: Record<string, string> = {
  crop: "从横版封面居中裁出",
  layout: "按封面配方自动排版",
  stacked: "临时拼版，建议让助手重做",
};
const ASPECT: Record<string, string> = { "16:9": "aspect-video", "4:3": "aspect-[4/3]", "3:4": "aspect-[3/4]" };
const USE: Record<string, string> = { "16:9": "B站", "4:3": "抖音横封面 · B站", "3:4": "抖音竖封面 · 小红书" };

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function tagLine(tags: string[]): string {
  return tags.map((t) => `#${t.replace(/^#/, "")}`).join(" ");
}

function parseTags(raw: string): string[] {
  const out: string[] = [];
  for (const t of raw.split(/[\s,，、#]+/)) {
    const v = t.trim();
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

function Count({ n, max }: { n: number; max: number }) {
  return <span className={`tabular-nums text-xs ${n > max ? "font-semibold text-rose-600" : "text-[var(--text-muted)]"}`}>{n}/{max}</span>;
}

function CopyBtn({ text, label = "复制" }: { text: string; label?: string }) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      disabled={!text.trim()}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          window.setTimeout(() => setDone(false), 1400);
        } else toast("error", "复制失败，手动选中复制吧");
      }}
      className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
    >
      {done ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
      {done ? "已复制" : label}
    </button>
  );
}

function FieldRow({ label, right, children }: { label: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium text-[var(--text-primary)]">{label}</span>
        <div className="ml-auto flex items-center gap-1">{right}</div>
      </div>
      {children}
    </div>
  );
}

function CoverCard({ slot, busy, onMake }: { slot: CoverSlot; busy: boolean; onMake?: () => void }) {
  const a = slot.asset;
  return (
    <Card className="flex flex-col overflow-hidden">
      <div className="flex flex-1 items-center justify-center bg-[var(--bg-subtle)] p-3">
        <div className={`${ASPECT[slot.ratio]} ${slot.ratio === "3:4" ? "h-56" : "w-full"} overflow-hidden rounded-lg ring-1 ring-[var(--border)]`}>
          {a ? (
            <a href={a.url} target="_blank" rel="noreferrer" title="看大图">
              <Thumb id={a.id} alt={slot.label} width={640} className="h-full w-full" />
            </a>
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1 border-2 border-dashed border-[var(--border-strong)] text-xs text-[var(--text-muted)]">
              <ImagePlus className="h-5 w-5 opacity-60" />
              还没有
            </div>
          )}
        </div>
      </div>
      <div className="space-y-2 p-3">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-medium">{slot.label}</span>
          <span className="truncate text-xs text-[var(--text-muted)]">{USE[slot.ratio]}</span>
        </div>
        <p className={`text-xs ${a?.auto === "stacked" ? "text-amber-600" : "text-[var(--text-muted)]"}`}>
          {a ? (a.auto ? COVER_NOTE[a.auto] : "助手做的正式封面") : slot.ratio === "16:9" ? "在「素材」里上传封面" : "可以自动生成"}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {a && (
            <a href={downloadUrl(a.id)} className={buttonClass("secondary", "sm")}>
              <Download className="h-3.5 w-3.5" /> 下载
            </a>
          )}
          {onMake && (!a || a.auto) && (
            <Button size="sm" variant={a ? "ghost" : "primary"} disabled={busy} onClick={onMake} icon={a ? <RefreshCw className="h-3.5 w-3.5" /> : <Wand2 className="h-3.5 w-3.5" />}>
              {a ? "重新生成" : "生成"}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

function PlatformPanel({
  ep,
  p,
  covers,
  onSaved,
}: {
  ep: Episode;
  p: PublishPlatform;
  covers: CoverSlot[];
  onSaved: (o: PublishOverview) => void;
}) {
  const toast = useToast();
  const [kit, setKit] = useState<PublishKit>(p.kit);
  const [tagsRaw, setTagsRaw] = useState(tagLine(p.kit.tags));
  const [saving, setSaving] = useState(false);
  const [link, setLink] = useState("");
  const [day, setDay] = useState(today());
  const declKey = `hub.decl.${ep.id}.${p.id}`;
  const [declared, setDeclared] = useState(() => localStorage.getItem(declKey) === "1");

  const kitSig = JSON.stringify(p.kit);
  useEffect(() => {
    setKit(p.kit);
    setTagsRaw(tagLine(p.kit.tags));
  }, [kitSig]);

  const tags = useMemo(() => parseTags(tagsRaw), [tagsRaw]);
  const dirty =
    kit.title !== p.kit.title ||
    kit.description !== p.kit.description ||
    kit.chapters !== p.kit.chapters ||
    kit.pinned_comment !== p.kit.pinned_comment ||
    tags.join(" ") !== p.kit.tags.join(" ");

  const have = new Set<string>(covers.filter((c) => c.asset).map((c) => c.ratio));
  const hasLink = /(https?:\/\/|www\.)\S+/i.test(kit.description);
  const checks = [
    { ok: !!kit.title.trim() && kit.title.length <= p.title_max, text: kit.title.trim() ? `标题不超过 ${p.title_max} 字` : "填好标题" },
    { ok: !!kit.description.trim() && kit.description.length <= p.desc_max && !hasLink, text: hasLink ? "简介里别放链接" : `简介不超过 ${p.desc_max} 字` },
    { ok: tags.length > 0 && tags.length <= p.tags_max, text: `话题 1–${p.tags_max} 个` },
    ...p.covers.map((r) => ({ ok: have.has(r), text: `${r} 封面` })),
    { ok: declared, text: p.declaration, manual: true },
  ];

  async function save() {
    setSaving(true);
    try {
      const o = await api.savePublishKit(ep.id, p.id, { ...kit, tags });
      toast("success", `${p.name}文案已保存`);
      onSaved(o);
      nudgeLive();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function record() {
    try {
      const o = await api.addPublishRecord(ep.id, { platform: p.id, url: link, published_at: day });
      setLink("");
      toast("success", `已记下：${p.name}已发布`);
      onSaved(o);
      nudgeLive();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  const fullText = [kit.title, "", kit.description, "", tagLine(tags)].join("\n").trim();

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
      <Card className="space-y-5 p-4 sm:p-5">
        {p.source === "legacy" && (
          <p className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-muted)]">
            这些是从之前的合并文案里拆出来的，改完点保存就单独存好了。
          </p>
        )}
        {p.source === "empty" && (
          <p className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-muted)]">
            还没有{p.name}文案，可以自己填，也可以让助手接着写。
          </p>
        )}

        <FieldRow label="标题" right={<><Count n={kit.title.length} max={p.title_max} /><CopyBtn text={kit.title} /></>}>
          <Input value={kit.title} onChange={(e) => setKit({ ...kit, title: e.target.value })} placeholder={`${p.title_max} 字以内`} />
          {kit.alt_titles.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              <span className="text-xs leading-7 text-[var(--text-muted)]">换一个：</span>
              {kit.alt_titles.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setKit({ ...kit, title: t, alt_titles: [kit.title, ...kit.alt_titles.filter((x) => x !== t)].filter(Boolean) })}
                  className={`max-w-full truncate rounded-full px-2.5 py-1 text-left text-xs ring-1 cursor-pointer hover:bg-[var(--bg-subtle)] ${
                    t.length > p.title_max ? "text-[var(--text-muted)] ring-[var(--border)] line-through decoration-rose-400/60" : "ring-[var(--border-strong)]"
                  }`}
                  title={t.length > p.title_max ? `${t.length} 字，超出上限` : `${t.length} 字`}
                >
                  {t}
                </button>
              ))}
            </div>
          )}
        </FieldRow>

        <FieldRow
          label={p.id === "xiaohongshu" ? "正文" : "简介"}
          right={<><Count n={kit.description.length} max={p.desc_max} /><CopyBtn text={kit.description} /></>}
        >
          <TextArea rows={p.id === "bilibili" ? 9 : 7} value={kit.description} onChange={(e) => setKit({ ...kit, description: e.target.value })} />
        </FieldRow>

        <FieldRow label="话题" right={<><Count n={tags.length} max={p.tags_max} /><CopyBtn text={tagLine(tags)} /></>}>
          <Input value={tagsRaw} onChange={(e) => setTagsRaw(e.target.value)} placeholder="#话题 #话题，空格隔开" />
        </FieldRow>

        {p.chapters && (
          <FieldRow label="章节" right={<CopyBtn text={kit.chapters} />}>
            <TextArea rows={5} className="font-mono text-xs" value={kit.chapters} onChange={(e) => setKit({ ...kit, chapters: e.target.value })} placeholder="00:00 开场" />
          </FieldRow>
        )}

        <FieldRow label="置顶评论" right={<CopyBtn text={kit.pinned_comment} />}>
          <TextArea rows={3} value={kit.pinned_comment} onChange={(e) => setKit({ ...kit, pinned_comment: e.target.value })} placeholder="发完自己评论一条再置顶（可不填）" />
        </FieldRow>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-4">
          <Button variant="primary" disabled={!dirty || saving} onClick={save}>
            {saving ? "保存中…" : dirty ? "保存修改" : "已保存"}
          </Button>
          <CopyBtn text={fullText} label="复制标题＋简介＋话题" />
          {dirty && (
            <Button variant="ghost" size="sm" onClick={() => { setKit(p.kit); setTagsRaw(tagLine(p.kit.tags)); }}>
              撤销
            </Button>
          )}
        </div>
      </Card>

      <div className="space-y-4">
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold">发布前检查</h3>
          <ul className="space-y-2">
            {checks.map((c) => (
              <li key={c.text} className="flex items-start gap-2 text-sm">
                {"manual" in c ? (
                  <input
                    type="checkbox"
                    checked={declared}
                    onChange={(e) => {
                      setDeclared(e.target.checked);
                      localStorage.setItem(declKey, e.target.checked ? "1" : "0");
                    }}
                    className="mt-0.5 h-4 w-4 cursor-pointer accent-[var(--accent)]"
                    aria-label={c.text}
                  />
                ) : c.ok ? (
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                )}
                <span className={c.ok ? "text-[var(--text-secondary)]" : "text-[var(--text-primary)]"}>{c.text}</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="space-y-3 p-4">
          <h3 className="text-sm font-semibold">发布记录</h3>
          {p.records.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">还没在{p.name}发过</p>
          ) : (
            <ul className="space-y-1.5">
              {p.records.map((r) => (
                <li key={r.id} className="flex items-center gap-2 text-sm">
                  <Check className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span className="tabular-nums">{r.published_at}</span>
                  {r.url && (
                    <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[var(--accent)] hover:underline">
                      看作品 <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <IconButton
                    label="删除这条记录"
                    className="ml-auto h-7 w-7"
                    onClick={async () => {
                      try {
                        onSaved(await api.deletePublishRecord(r.id));
                      } catch (e) {
                        toast("error", (e as Error).message);
                      }
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="作品链接（可直接粘分享文案，可不填）" />
            <div className="flex gap-2">
              <Input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="w-40" />
              <Button variant="secondary" className="flex-1" onClick={record}>
                记为已发布
              </Button>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function PublishTab({ ep }: { ep: Episode }) {
  const toast = useToast();
  const [ov, setOv] = useState<PublishOverview | null>(null);
  const [pid, setPid] = useState<PlatformId>("douyin");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .publish(ep.id)
      .then(setOv)
      .catch((e) => toast("error", (e as Error).message));
  }, [ep.id, ep.updated_at]);

  async function make(ratios: string[]) {
    setBusy(true);
    try {
      const r = await api.makeCovers(ep.id, ratios, true);
      setOv(r.overview);
      if (r.generated.length) toast("success", `已生成 ${r.generated.map((g) => g.ratio).join("、")} 封面`);
      r.skipped.forEach((s) => toast("error", `${s.ratio}：${s.reason}`));
      nudgeLive();
    } catch (e) {
      toast("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!ov) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-56" />
        <Skeleton className="h-96" />
      </div>
    );
  }

  const missing = ov.covers.filter((c) => c.ratio !== "16:9" && !c.asset).map((c) => c.ratio);
  const p = ov.platforms.find((x) => x.id === pid) || ov.platforms[0];

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-semibold">封面</h2>
          {missing.length > 0 && ov.covers[0].asset && (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => make(missing)} icon={<Wand2 className="h-3.5 w-3.5" />}>
              {busy ? "生成中…" : "一键补齐"}
            </Button>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {ov.covers.map((c) => (
            <CoverCard key={c.ratio} slot={c} busy={busy} onMake={c.ratio === "16:9" ? undefined : () => make([c.ratio])} />
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-base font-semibold">文案</h2>
          {ov.platforms.map((x) => {
            const active = x.id === p.id;
            const posted = x.records.length > 0;
            return (
              <button
                key={x.id}
                type="button"
                onClick={() => setPid(x.id)}
                aria-pressed={active}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--text-primary)] text-[var(--bg-surface)]"
                    : "bg-[var(--bg-surface)] text-[var(--text-secondary)] ring-1 ring-[var(--border)] hover:text-[var(--text-primary)]"
                }`}
              >
                {x.name}
                {posted ? (
                  <span className={active ? "opacity-80" : "text-emerald-600"}>已发</span>
                ) : (
                  <span className={`h-1.5 w-1.5 rounded-full ${x.ready ? "bg-emerald-500" : "bg-amber-500"}`} aria-label={x.ready ? "可以发" : "还有问题"} />
                )}
              </button>
            );
          })}
        </div>
        <PlatformPanel key={p.id} ep={ep} p={p} covers={ov.covers} onSaved={setOv} />
      </section>
    </div>
  );
}
