export interface StageMeta {
  stage: number;
  name: string;
  checkpoint: number | null;
}

export interface Series {
  id: string;
  name: string;
  short_name: string;
  description: string;
  config: Record<string, unknown>;
  user_style_md: string;
  created_at: string;
  updated_at: string;
  episode_count?: number;
  waiting_review_count?: number;
  series_asset_count?: number;
  anchor_id?: string | null;
  assets?: Asset[];
}

export type CheckpointStatus = "working" | "waiting_review" | "approved" | "changes_requested" | "published";

export interface Episode {
  id: string;
  series_id: string;
  series_name?: string;
  slug: string;
  episode_no: number;
  title: string;
  topic: string;
  stage: number;
  checkpoint_status: CheckpointStatus;
  checkpoint_no: number | null;
  checkpoint_note: string;
  handoff_md: string;
  doc_keys?: string[] | null;
  docs?: Record<string, string>;
  locked_by: string | null;
  locked_at: string | null;
  lock_expires_at: string | null;
  created_at: string;
  updated_at: string;
  asset_count?: number;
  rejected_asset_count?: number;
  open_comment_count?: number;
  cover_id?: string | null;
  cover_url?: string | null;
  has_final_video?: boolean;
  final_video_url?: string | null;
  video_kind?: "final" | "sample" | "render" | null;
  duration_sec?: number | null;
  published_platforms?: string[];
  assets?: Asset[];
}

export type PlatformId = "douyin" | "xiaohongshu" | "bilibili";

export interface PublishKit {
  title: string;
  alt_titles: string[];
  description: string;
  tags: string[];
  chapters: string;
  pinned_comment: string;
}

export interface PublishIssue {
  level: "error" | "warn";
  field: "title" | "description" | "tags" | "chapters" | "covers";
  text: string;
}

export interface PublishRecord {
  id: string;
  platform: PlatformId;
  platform_name: string;
  url: string;
  published_at: string;
  note: string;
  created_at: string;
}

export interface PublishPlatform {
  id: PlatformId;
  name: string;
  doc: string;
  title_max: number;
  desc_max: number;
  tags_max: number;
  chapters: boolean;
  covers: string[];
  declaration: string;
  kit: PublishKit;
  source: "doc" | "legacy" | "empty";
  issues: PublishIssue[];
  ready: boolean;
  records: PublishRecord[];
}

export interface CoverSlot {
  ratio: "16:9" | "4:3" | "3:4";
  label: string;
  asset: null | {
    id: string;
    logical_path: string;
    url: string;
    version: number;
    size_bytes: number;
    auto: "crop" | "layout" | "stacked" | null;
    created_at: string;
  };
}

export interface PublishOverview {
  episode_id: string;
  series_id: string;
  title: string;
  episode_no: number;
  has_video: boolean;
  duration_sec: number | null;
  covers: CoverSlot[];
  can_layout_3x4: boolean;
  platforms: PublishPlatform[];
  records: PublishRecord[];
}

export type ReviewStatus = "pending" | "approved" | "rejected";

export interface Asset {
  id: string;
  scope: "series" | "episode";
  series_id: string;
  episode_id: string | null;
  logical_path: string;
  category: string;
  shot_id: string;
  version: number;
  is_active: boolean;
  review_status: ReviewStatus;
  review_note: string;
  sha256: string;
  size_bytes: number;
  mime_type: string;
  meta: Record<string, unknown>;
  created_by: string;
  created_at: string;
  url: string;
}

export interface ActivityLog {
  id: number;
  series_id: string;
  episode_id: string | null;
  actor: string;
  action: string;
  summary: string;
  created_at: string;
}

export interface Comment {
  id: string;
  episode_id: string;
  video_asset_id: string | null;
  video_label: string;
  t_seconds: number;
  timecode: string;
  text: string;
  status: "open" | "resolved";
  author: string;
  resolve_note: string;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}

export interface ApiToken {
  id: string;
  name: string;
  token_prefix: string;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface Changes {
  rev: number;
  changed: boolean;
  full?: boolean;
  episode_ids: string[];
  series_ids: string[];
}

/** All versions of one file, newest first, with the one currently in use. */
export interface AssetGroup {
  key: string;
  active: Asset;
  versions: Asset[];
}

export interface SearchSettings {
  base_url: string;
  model: string;
  system_prompt: string;
  default_system_prompt: string;
  timeout_sec: number;
  has_key: boolean;
  key_masked: string;
  key_source: "saved" | "env" | "";
  configured: boolean;
}

export interface SearchModel {
  id: string;
  recommended: boolean;
  chat: boolean;
}

export interface SearchResult {
  answer: string;
  sources: { url: string; title: string }[];
  model: string;
  elapsed_ms: number;
  verdict?: string | null;
}
