import type { Asset, AssetGroup } from "./types";
import { baseName, naturalCompare, stripExt } from "./format";
import { VIDEO_NAMES } from "./labels";

export type PreviewKind = "image" | "audio" | "video" | "text" | "file";

export function previewKind(a: Asset): PreviewKind {
  const m = a.mime_type || "";
  const p = a.logical_path.toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("text/") || m.includes("json") || /\.(srt|vtt|ass|md|txt|json)$/.test(p)) return "text";
  return "file";
}

/** Group every version of the same file together; the active one leads. */
export function groupVersions(assets: Asset[]): AssetGroup[] {
  const map = new Map<string, Asset[]>();
  for (const a of assets) {
    const key = `${a.scope}:${a.episode_id ?? ""}:${a.logical_path}`;
    const list = map.get(key);
    if (list) list.push(a);
    else map.set(key, [a]);
  }
  const out: AssetGroup[] = [];
  for (const [key, versions] of map) {
    versions.sort((x, y) => y.version - x.version);
    out.push({ key, versions, active: versions.find((v) => v.is_active) ?? versions[0] });
  }
  out.sort((a, b) => naturalCompare(a.active.logical_path, b.active.logical_path));
  return out;
}

export function displayName(a: Asset): string {
  if (VIDEO_NAMES[a.logical_path]) return VIDEO_NAMES[a.logical_path];
  if (a.logical_path === "publish/cover.jpg") return "发布封面";
  if (a.logical_path === "out/cover.png") return "高清封面";
  if (a.shot_id && a.shot_id !== "COVER") return `镜头 ${a.shot_id}`;
  return stripExt(baseName(a.logical_path));
}

export interface GroupDef {
  id: string;
  label: string;
  test: (a: Asset) => boolean;
  reviewable?: boolean;
}

const isImage = (a: Asset) => a.mime_type.startsWith("image/");
const isAudio = (a: Asset) => a.mime_type.startsWith("audio/") || /\.(mp3|wav|m4a|ogg)$/i.test(a.logical_path);
const isCoverPath = (p: string) =>
  ["publish/cover.jpg", "out/cover.png", "out/cover.jpg", "public/assets/shots/cover-bg.png"].includes(p);

export function isShotImage(a: Asset): boolean {
  const p = a.logical_path;
  return (
    isImage(a) &&
    !isCoverPath(p) &&
    (p.startsWith("public/assets/shots/") || p.startsWith("public/assets/characters/") || a.category === "shot_image") &&
    !p.startsWith("qc/") &&
    !p.startsWith("out/")
  );
}

/** First matching group wins, so order matters. */
export const EPISODE_GROUPS: GroupDef[] = [
  { id: "video", label: "视频", test: (a) => a.mime_type.startsWith("video/") },
  { id: "cover", label: "封面", test: (a) => isImage(a) && (isCoverPath(a.logical_path) || (a.category === "cover" && !a.logical_path.startsWith("qc/"))), reviewable: true },
  { id: "shots", label: "镜头图", test: isShotImage, reviewable: true },
  { id: "voice", label: "配音", test: (a) => isAudio(a) && a.category !== "bgm" && !/bgm/i.test(a.logical_path) },
  { id: "music", label: "背景音乐", test: (a) => isAudio(a) },
  { id: "subtitle", label: "字幕", test: (a) => /\.(srt|vtt|ass)$/i.test(a.logical_path) },
  { id: "qc", label: "质检图", test: (a) => isImage(a) && (a.logical_path.startsWith("qc/") || a.logical_path.startsWith("out/shots/") || a.category === "qc") },
  { id: "other", label: "其他", test: () => true },
];

export const SERIES_GROUPS: GroupDef[] = [
  { id: "style", label: "风格锚点", test: (a) => a.category === "style_anchor", reviewable: true },
  { id: "sheet", label: "角色设定", test: (a) => a.category === "character_sheet", reviewable: true },
  { id: "pose", label: "角色姿势", test: (a) => a.category === "character_pose", reviewable: true },
  { id: "bgm", label: "背景音乐", test: (a) => a.category === "bgm" || (isAudio(a) && /bgm/i.test(a.logical_path)) },
  { id: "audio", label: "其他音频", test: isAudio },
  { id: "image", label: "其他图片", test: isImage, reviewable: true },
  { id: "other", label: "其他", test: () => true },
];

export function bucketize(groups: AssetGroup[], defs: GroupDef[]): Map<string, AssetGroup[]> {
  const out = new Map<string, AssetGroup[]>(defs.map((d) => [d.id, []]));
  for (const g of groups) {
    const def = defs.find((d) => d.test(g.active));
    out.get(def ? def.id : "other")!.push(g);
  }
  return out;
}

/** Where a file uploaded from the web lands, per chosen type. */
export interface UploadTarget {
  id: string;
  label: string;
  path: (fileName: string) => string;
  category?: string;
  accept?: (f: File) => boolean;
}

const img = (f: File) => f.type.startsWith("image/");
const aud = (f: File) => f.type.startsWith("audio/");
const vid = (f: File) => f.type.startsWith("video/");

export const EPISODE_UPLOAD_TARGETS: UploadTarget[] = [
  { id: "final", label: "最终成片", path: () => "out/final.mp4", category: "video", accept: vid },
  { id: "sample", label: "样片", path: () => "out/shots/sample.mp4", category: "video", accept: vid },
  { id: "cover", label: "封面", path: (n) => (/\.jpe?g$/i.test(n) ? "publish/cover.jpg" : "out/cover.png"), category: "cover", accept: img },
  { id: "shot", label: "镜头图", path: (n) => `public/assets/shots/${n}`, category: "shot_image", accept: img },
  { id: "voice", label: "配音", path: (n) => `audio/vo/${n}`, category: "audio", accept: aud },
  { id: "bgm", label: "背景音乐", path: (n) => `audio/bgm/${n}`, category: "bgm", accept: aud },
  { id: "subtitle", label: "字幕", path: () => "out/subtitles.srt", accept: (f) => /\.(srt|vtt|ass)$/i.test(f.name) },
  { id: "qc", label: "质检图", path: (n) => `qc/${n}`, category: "qc", accept: img },
  { id: "other", label: "其他", path: (n) => `misc/${n}`, category: "other" },
];

export const SERIES_UPLOAD_TARGETS: UploadTarget[] = [
  { id: "style", label: "风格锚点", path: (n) => `public/assets/series/style/${n}`, category: "style_anchor", accept: img },
  { id: "sheet", label: "角色设定", path: (n) => `public/assets/series/characters/${n}`, category: "character_sheet", accept: img },
  { id: "pose", label: "角色姿势", path: (n) => `public/assets/series/characters/poses/${n}`, category: "character_pose", accept: img },
  { id: "bgm", label: "背景音乐", path: (n) => `public/assets/series/bgm/${n}`, category: "bgm", accept: aud },
  { id: "other", label: "其他", path: (n) => `public/assets/series/misc/${n}`, category: "other" },
];

export function guessTarget(f: File, targets: UploadTarget[]): UploadTarget {
  const name = f.name.toLowerCase();
  if (targets === EPISODE_UPLOAD_TARGETS) {
    if (vid(f)) return targets.find((t) => t.id === (name.includes("sample") || name.includes("样片") ? "sample" : "final"))!;
    if (img(f) && (name.includes("cover") || name.includes("封面"))) return targets.find((t) => t.id === "cover")!;
    if (aud(f) && (name.includes("bgm") || name.includes("音乐"))) return targets.find((t) => t.id === "bgm")!;
  } else {
    if (img(f) && (name.includes("anchor") || name.includes("style") || name.includes("风格"))) return targets[0];
    if (img(f) && (name.includes("sheet") || name.includes("设定"))) return targets[1];
  }
  return targets.find((t) => t.accept?.(f)) ?? targets[targets.length - 1];
}

export interface Chapter {
  label: string;
  seconds: number;
}

/** Chapters from the publish text: lines like "01:23 标题" or "1:02:03 标题". */
export function parseChapters(md: string | undefined): Chapter[] {
  if (!md) return [];
  const out: Chapter[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = line.trim().match(/^(?:[-*]\s*)?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+(.+)$/);
    if (m) {
      const sec = (m[1] ? parseInt(m[1], 10) * 3600 : 0) + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
      out.push({ seconds: sec, label: m[4].trim() });
    }
  }
  return out;
}

export interface ShotInfo {
  chapter?: string;
  narration?: string;
}

export function parseShots(raw: string | undefined): Record<string, ShotInfo> {
  const map: Record<string, ShotInfo> = {};
  if (!raw) return map;
  try {
    const parsed = JSON.parse(raw);
    for (const s of parsed?.shots || []) {
      if (s?.id) map[String(s.id)] = { chapter: s.chapter, narration: s.narration };
    }
  } catch {
    // not valid json yet
  }
  return map;
}
