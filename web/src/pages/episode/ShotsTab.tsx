import { Suspense, lazy, useMemo, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { Asset, AssetGroup, ReviewStatus } from "../../lib/types";
import { api } from "../../lib/api";
import { stripExt, baseName } from "../../lib/format";
import { toggleAudio, usePlayingAudio } from "../../lib/audio";
import { nudgeLive } from "../../lib/live";
import { useToast } from "../../lib/toast";
import { REVIEW_TEXT } from "../../lib/labels";
import type { ShotInfo } from "../../lib/assets";
import { AssetTile } from "../../components/AssetTile";
import { Button } from "../../ui/Button";
import { Empty } from "../../ui/Card";
import { FilterPill } from "../../ui/Chip";

const Lightbox = lazy(() => import("../../components/Lightbox"));

type Filter = "all" | ReviewStatus;

export function shotKey(a: Asset): string {
  return a.shot_id && a.shot_id !== "COVER" ? a.shot_id : stripExt(baseName(a.logical_path));
}

function VoiceButton({ id }: { id: string }) {
  const playing = usePlayingAudio() === id;
  return (
    <button
      onClick={() => toggleAudio(id)}
      className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs text-white hover:bg-white/20 cursor-pointer"
    >
      {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
      听这一镜的配音
    </button>
  );
}

export function ShotsTab({
  shots,
  voiceByShot,
  shotInfo,
  onChanged,
}: {
  shots: AssetGroup[];
  voiceByShot: Record<string, string>;
  shotInfo: Record<string, ShotInfo>;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>("all");
  const [box, setBox] = useState<number | null>(null);

  const counts = useMemo(() => {
    const c = { pending: 0, approved: 0, rejected: 0 };
    shots.forEach((g) => c[g.active.review_status]++);
    return c;
  }, [shots]);
  const list = useMemo(() => (filter === "all" ? shots : shots.filter((g) => g.active.review_status === filter)), [shots, filter]);
  // freeze the lightbox list by key so approving under a "待看" filter doesn't shift items away
  const [boxKeys, setBoxKeys] = useState<string[]>([]);
  const byKey = useMemo(() => new Map(shots.map((g) => [g.key, g])), [shots]);
  const boxList = boxKeys.map((k) => byKey.get(k)).filter(Boolean) as AssetGroup[];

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

  async function approveAllPending() {
    const ids = shots.filter((g) => g.active.review_status === "pending").map((g) => g.active.id);
    if (!ids.length || !window.confirm(`把 ${ids.length} 张待看的镜头全部标为通过？`)) return;
    try {
      await api.batchReview(ids, "approved");
      toast("success", `已通过 ${ids.length} 张`);
      nudgeLive();
      onChanged();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }

  if (!shots.length) return <Empty>这一期还没有镜头图</Empty>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <FilterPill active={filter === "all"} onClick={() => setFilter("all")} count={shots.length}>
          全部
        </FilterPill>
        {(["pending", "rejected", "approved"] as const).map((s) => (
          <FilterPill key={s} active={filter === s} onClick={() => setFilter(s)} count={counts[s]}>
            {REVIEW_TEXT[s]}
          </FilterPill>
        ))}
        {counts.pending > 0 && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={approveAllPending}>
            待看的全部通过
          </Button>
        )}
      </div>

      {list.length === 0 ? (
        <Empty>没有{REVIEW_TEXT[filter as ReviewStatus] ?? ""}的镜头</Empty>
      ) : (
        <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {list.map((g, i) => {
            const k = shotKey(g.active);
            return (
              <AssetTile
                key={g.key}
                group={g}
                name={`镜头 ${k}`}
                subtitle={shotInfo[k]?.narration}
                reviewable
                checker
                onOpen={() => {
                  setBoxKeys(list.map((x) => x.key));
                  setBox(i);
                }}
                onQuickReview={(s) => {
                  if (s === "rejected") {
                    const note = window.prompt("打回原因");
                    if (note?.trim()) review(g.active, s, note.trim());
                  } else review(g.active, s, "");
                }}
              />
            );
          })}
        </div>
      )}

      {box !== null && boxList.length > 0 && (
        <Suspense fallback={null}>
          <Lightbox
            groups={boxList}
            index={Math.min(box, boxList.length - 1)}
            onIndex={setBox}
            onClose={() => setBox(null)}
            reviewable={() => true}
            onReview={review}
            onActivate={activate}
            name={(g) => `镜头 ${shotKey(g.active)}`}
            caption={(g) => {
              const k = shotKey(g.active);
              const info = shotInfo[k];
              return (
                <div className="space-y-2">
                  {info?.chapter && <div className="text-xs text-white/45">{info.chapter}</div>}
                  {info?.narration && <p>{info.narration}</p>}
                  {voiceByShot[k] && <VoiceButton id={voiceByShot[k]} />}
                </div>
              );
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
