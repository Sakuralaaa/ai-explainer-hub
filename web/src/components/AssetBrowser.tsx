import { Suspense, lazy, useMemo, useState, type ReactNode } from "react";
import { Upload } from "lucide-react";
import type { Asset, AssetGroup, ReviewStatus } from "../lib/types";
import { api } from "../lib/api";
import { bucketize, groupVersions, type GroupDef, type UploadTarget } from "../lib/assets";
import { nudgeLive } from "../lib/live";
import { useToast } from "../lib/toast";
import { REVIEW_TEXT } from "../lib/labels";
import { Button } from "../ui/Button";
import { Empty } from "../ui/Card";
import { FilterPill } from "../ui/Chip";
import { AssetTile } from "./AssetTile";
import { UploadModal } from "./UploadModal";

const Lightbox = lazy(() => import("./Lightbox"));

const PREVIEW_COUNT = 12;
type StatusFilter = "all" | ReviewStatus;

/** Every file of a series or an episode, grouped by plain-language type, with filters, preview and versions. */
export function AssetBrowser({
  assets,
  defs,
  onChanged,
  upload,
  caption,
  emptyText = "还没有素材",
}: {
  assets: Asset[];
  defs: GroupDef[];
  onChanged: () => void;
  upload?: { scope: "series" | "episode"; seriesId: string; episodeId?: string; targets: UploadTarget[] };
  caption?: (g: AssetGroup) => ReactNode;
  emptyText?: string;
}) {
  const toast = useToast();
  const [type, setType] = useState<string>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [box, setBox] = useState<{ list: AssetGroup[]; index: number } | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const allGroups = useMemo(() => groupVersions(assets), [assets]);
  const byKey = useMemo(() => new Map(allGroups.map((g) => [g.key, g])), [allGroups]);
  const buckets = useMemo(() => bucketize(allGroups, defs), [allGroups, defs]);
  const reviewableIds = useMemo(() => new Set(defs.filter((d) => d.reviewable).map((d) => d.id)), [defs]);
  const isReviewable = (defId: string) => reviewableIds.has(defId);

  const filtered = useMemo(() => {
    const out = new Map<string, AssetGroup[]>();
    for (const d of defs) {
      let list = buckets.get(d.id) || [];
      if (status !== "all") list = d.reviewable ? list.filter((g) => g.active.review_status === status) : [];
      out.set(d.id, list);
    }
    return out;
  }, [buckets, defs, status]);

  const nonEmpty = defs.filter((d) => (buckets.get(d.id) || []).length > 0);
  const anyReviewable = nonEmpty.some((d) => d.reviewable);
  const statusCounts = useMemo(() => {
    const c: Record<string, number> = { pending: 0, approved: 0, rejected: 0 };
    for (const d of defs) if (d.reviewable) for (const g of buckets.get(d.id) || []) c[g.active.review_status]++;
    return c;
  }, [buckets, defs]);

  // keep the open lightbox pointed at fresh data after a review / version change
  const boxList = box ? box.list.map((g) => byKey.get(g.key) ?? g) : [];

  async function review(a: Asset, s: "approved" | "rejected" | "pending", note: string) {
    try {
      await api.reviewAsset(a.id, s, note);
      nudgeLive();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  async function activate(a: Asset) {
    try {
      await api.activateAsset(a.id);
      toast("success", `已改用第 ${a.version} 版`);
      nudgeLive();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  async function quick(g: AssetGroup, s: "approved" | "rejected") {
    if (s === "rejected") {
      const note = window.prompt("打回原因");
      if (!note?.trim()) return;
      await review(g.active, s, note.trim());
    } else {
      await review(g.active, s, "");
    }
  }

  const sections = type === "all" ? nonEmpty : nonEmpty.filter((d) => d.id === type);
  const shownTotal = sections.reduce((n, d) => n + (filtered.get(d.id) || []).length, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
            <FilterPill active={type === "all"} onClick={() => setType("all")}>
              全部类型
            </FilterPill>
            {nonEmpty.map((d) => (
              <FilterPill key={d.id} active={type === d.id} onClick={() => setType(d.id)} count={(buckets.get(d.id) || []).length}>
                {d.label}
              </FilterPill>
            ))}
          </div>
          {anyReviewable && (
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
              {(["all", "pending", "rejected", "approved"] as StatusFilter[]).map((s) => (
                <FilterPill key={s} active={status === s} onClick={() => setStatus(s)} count={s === "all" ? undefined : statusCounts[s]}>
                  {s === "all" ? "全部状态" : REVIEW_TEXT[s]}
                </FilterPill>
              ))}
            </div>
          )}
        </div>
        {upload && (
          <Button size="sm" onClick={() => setUploadOpen(true)} icon={<Upload className="h-4 w-4" />}>
            上传
          </Button>
        )}
      </div>

      {nonEmpty.length === 0 || shownTotal === 0 ? (
        <Empty>{nonEmpty.length === 0 ? emptyText : "没有符合筛选条件的素材"}</Empty>
      ) : (
        sections.map((d) => {
          const list = filtered.get(d.id) || [];
          if (!list.length) return null;
          const open = type !== "all" || expanded.has(d.id);
          const shown = open ? list : list.slice(0, PREVIEW_COUNT);
          return (
            <section key={d.id} className="space-y-3">
              {type === "all" && (
                <h3 className="text-sm font-semibold text-[var(--text-secondary)]">
                  {d.label} <span className="font-normal text-[var(--text-muted)]">{list.length}</span>
                </h3>
              )}
              <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                {shown.map((g, i) => (
                  <AssetTile
                    key={g.key}
                    group={g}
                    reviewable={isReviewable(d.id)}
                    checker={d.id === "pose" || d.id === "sheet" || d.id === "shots"}
                    onOpen={() => setBox({ list, index: i })}
                    onQuickReview={isReviewable(d.id) ? (s) => quick(g, s) : undefined}
                  />
                ))}
              </div>
              {list.length > shown.length && (
                <button
                  onClick={() => setExpanded((s) => new Set(s).add(d.id))}
                  className="text-sm font-medium text-[var(--accent)] hover:underline cursor-pointer"
                >
                  展开全部 {list.length} 个
                </button>
              )}
            </section>
          );
        })
      )}

      {box && (
        <Suspense fallback={null}>
          <Lightbox
            groups={boxList}
            index={box.index}
            onIndex={(i) => setBox({ ...box, index: i })}
            onClose={() => setBox(null)}
            reviewable={(g) => !!defs.find((d) => d.test(g.active))?.reviewable}
            onReview={review}
            onActivate={activate}
            caption={caption}
          />
        </Suspense>
      )}

      {upload && (
        <UploadModal
          open={uploadOpen}
          onClose={() => setUploadOpen(false)}
          scope={upload.scope}
          seriesId={upload.seriesId}
          episodeId={upload.episodeId}
          targets={upload.targets}
          onUploaded={() => {
            nudgeLive();
            onChanged();
          }}
        />
      )}
    </div>
  );
}
