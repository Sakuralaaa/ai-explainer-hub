import type { CheckpointStatus, Episode, ReviewStatus } from "./types";

export type Tone = "neutral" | "amber" | "green" | "red" | "blue";

export const STATUS_TEXT: Record<CheckpointStatus, string> = {
  working: "制作中",
  waiting_review: "待我确认",
  approved: "已确认",
  changes_requested: "返工中",
  published: "已发布",
};

const STATUS_TONE: Record<CheckpointStatus, Tone> = {
  working: "neutral",
  waiting_review: "amber",
  approved: "green",
  changes_requested: "red",
  published: "blue",
};

/** The single chip shown for an episode on the cover wall. */
export function episodeChip(ep: Pick<Episode, "checkpoint_status" | "video_kind">): { label: string; tone: Tone } {
  if (ep.checkpoint_status === "working" && ep.video_kind === "final") return { label: "成片已出", tone: "green" };
  return { label: STATUS_TEXT[ep.checkpoint_status] ?? "制作中", tone: STATUS_TONE[ep.checkpoint_status] ?? "neutral" };
}

export const REVIEW_TEXT: Record<ReviewStatus, string> = {
  pending: "待看",
  approved: "通过",
  rejected: "打回",
};

export const REVIEW_TONE: Record<ReviewStatus, Tone> = {
  pending: "neutral",
  approved: "green",
  rejected: "red",
};

export const VIDEO_NAMES: Record<string, string> = {
  "out/final.mp4": "最终成片",
  "out/shots/sample.mp4": "样片",
  "out/video.mp4": "渲染版",
};

export const DOC_NAMES: Record<string, string> = {
  "brief.md": "选题说明",
  "research.md": "调研笔记",
  "script.md": "口播稿",
  "storyboard.md": "分镜说明",
  "shots.json": "镜头表",
  "src/data/timeline.json": "时间轴",
  "qc/report.md": "质检报告",
  "publish/douyin.md": "抖音文案",
  "publish/xiaohongshu.md": "小红书文案",
  "publish/bilibili.md": "B站文案",
  "publish/legacy-combined.md": "旧版合并文案",
};

export const PLATFORM_NAMES: Record<string, string> = { douyin: "抖音", xiaohongshu: "小红书", bilibili: "B站" };

export const DOC_ORDER = Object.keys(DOC_NAMES);

export function docName(key: string): string {
  return DOC_NAMES[key] ?? (key.split("/").pop() || key).replace(/\.(md|json|txt)$/i, "");
}

export function friendlyActor(actor: string): string {
  if (!actor || actor === "owner") return "我";
  if (actor === "agent-env" || actor === "agent") return "助手";
  return actor.replace(/^agent:/, "");
}

const STATUS_WORDS: Record<string, string> = {
  working: "制作中",
  waiting_review: "等待确认",
  approved: "已确认",
  changes_requested: "需要返工",
  published: "已发布",
};

/** Turn stored activity summaries (which may contain file paths and status keys) into plain Chinese. */
const FILE_WORDS: Record<string, string> = {
  "final.mp4": "最终成片",
  "sample.mp4": "样片",
  "video.mp4": "渲染版",
  "cover.jpg": "封面",
  "cover.png": "封面",
  "subtitles.srt": "字幕",
};

export function friendlyActivity(summary: string): string {
  return summary
    .replace(/(?:[\w.-]+\/)+([\w.-]+)/g, "$1")
    .replace(/\b(final\.mp4|sample\.mp4|video\.mp4|cover\.jpg|cover\.png|subtitles\.srt)\b/g, (m) => FILE_WORDS[m] ?? m)
    .replace(/认领分集/g, "开始做这一期")
    .replace(/释放认领并完成交接/g, "交接完成")
    .replace(/生效版本/g, "在用版本")
    .replace(/项资产/g, "个素材")
    .replace(/\s*\(v(\d+)\)/g, "（第$1版）")
    .replace(/v(\d+)\b/g, "第$1版")
    .replace(/\b(working|waiting_review|approved|changes_requested|published)\b/g, (m) => STATUS_WORDS[m] ?? m)
    .replace(/阶段→(\d+)/g, "阶段改为 $1");
}
