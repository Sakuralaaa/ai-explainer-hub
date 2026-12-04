export interface StageMeta {
  stage: number;
  name: string;
  checkpoint: number | null;
}

export interface HubStats {
  series_count: number;
  episode_count: number;
  waiting_review_count: number;
  published_count: number;
  active_assets: number;
  total_versions: number;
  logical_bytes: number;
  unique_bytes: number;
  saved_bytes: number;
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
  assets?: Asset[];
}

export type CheckpointStatus =
  | "working"
  | "waiting_review"
  | "approved"
  | "changes_requested"
  | "published";

export interface Episode {
  id: string;
  series_id: string;
  slug: string;
  episode_no: number;
  title: string;
  topic: string;
  stage: number;
  checkpoint_status: CheckpointStatus;
  checkpoint_no: number | null;
  checkpoint_note: string;
  handoff_md: string;
  doc_keys: string[];
  docs?: Record<string, string>;
  locked_by: string | null;
  locked_at: string | null;
  lock_expires_at: string | null;
  created_at: string;
  updated_at: string;
  asset_count?: number;
  rejected_asset_count?: number;
  cover_url?: string | null;
  has_final_video?: boolean;
  final_video_url?: string | null;
  assets?: Asset[];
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
  details: Record<string, unknown>;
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

export interface ToastItem {
  id: string;
  kind: "success" | "error" | "info";
  message: string;
}
