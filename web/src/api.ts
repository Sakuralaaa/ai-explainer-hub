import type { ActivityLog, ApiToken, Asset, Episode, HubStats, Series, StageMeta } from "./types";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: {
      ...(init?.body && !(init.body instanceof FormData)
        ? { "Content-Type": "application/json" }
        : {}),
      ...(init?.headers || {}),
    },
    ...init,
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) msg = String(data.detail);
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  authStatus: () =>
    req<{ authenticated: boolean; actor: string | null; kind: string | null; stages: StageMeta[] }>(
      "/api/auth/status"
    ),
  login: (password: string) =>
    req<{ ok: boolean; actor: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  logout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  stats: () => req<HubStats>("/api/stats"),

  listSeries: () => req<{ series: Series[] }>("/api/series"),
  getSeries: (id: string) => req<Series>(`/api/series/${encodeURIComponent(id)}`),
  upsertSeries: (payload: {
    id: string;
    name: string;
    short_name?: string;
    description?: string;
    config?: Record<string, unknown>;
    user_style_md?: string;
  }) => req<Series>("/api/series", { method: "POST", body: JSON.stringify(payload) }),
  patchSeries: (
    id: string,
    payload: {
      name?: string;
      short_name?: string;
      description?: string;
      config?: Record<string, unknown>;
      user_style_md?: string;
    }
  ) =>
    req<Series>(`/api/series/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  listEpisodes: (seriesId?: string) =>
    req<{ episodes: Episode[] }>(
      seriesId ? `/api/episodes?series_id=${encodeURIComponent(seriesId)}` : "/api/episodes"
    ),
  getEpisode: (id: string) => req<Episode>(`/api/episodes/${encodeURIComponent(id)}`),
  createEpisode: (payload: {
    series_id: string;
    slug: string;
    title: string;
    episode_no?: number;
    topic?: string;
  }) => req<Episode>("/api/episodes", { method: "POST", body: JSON.stringify(payload) }),
  patchEpisode: (id: string, payload: Record<string, unknown>) =>
    req<Episode>(`/api/episodes/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteEpisode: (id: string) =>
    req<{ ok: boolean }>(`/api/episodes/${encodeURIComponent(id)}`, { method: "DELETE" }),
  releaseEpisode: (id: string, payload: Record<string, unknown> = {}) =>
    req<Episode>(`/api/episodes/${encodeURIComponent(id)}/release`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  uploadAsset: (params: {
    file: File;
    scope: "series" | "episode";
    series_id: string;
    episode_id?: string;
    logical_path: string;
    category?: string;
    shot_id?: string;
    meta?: Record<string, unknown>;
    review_status?: string;
  }) => {
    const fd = new FormData();
    fd.append("file", params.file);
    fd.append("scope", params.scope);
    fd.append("series_id", params.series_id);
    fd.append("logical_path", params.logical_path);
    if (params.episode_id) fd.append("episode_id", params.episode_id);
    if (params.category) fd.append("category", params.category);
    if (params.shot_id) fd.append("shot_id", params.shot_id);
    if (params.meta) fd.append("meta_json", JSON.stringify(params.meta));
    if (params.review_status) fd.append("review_status", params.review_status);
    return req<Asset>("/api/assets/upload", { method: "POST", body: fd });
  },
  activateAsset: (id: string) =>
    req<Asset>(`/api/assets/${encodeURIComponent(id)}/activate`, { method: "POST" }),
  reviewAsset: (id: string, review_status: string, review_note = "") =>
    req<Asset>(`/api/assets/${encodeURIComponent(id)}/review`, {
      method: "PATCH",
      body: JSON.stringify({ review_status, review_note }),
    }),
  batchReviewAssets: (asset_ids: string[], review_status: string, review_note = "") =>
    req<{ updated: number }>("/api/assets/batch-review", {
      method: "POST",
      body: JSON.stringify({ asset_ids, review_status, review_note }),
    }),
  deleteAsset: (id: string) =>
    req<{ ok: boolean }>(`/api/assets/${encodeURIComponent(id)}`, { method: "DELETE" }),

  listActivity: (params: { series_id?: string; episode_id?: string; limit?: number }) => {
    const sp = new URLSearchParams();
    if (params.series_id) sp.set("series_id", params.series_id);
    if (params.episode_id) sp.set("episode_id", params.episode_id);
    if (params.limit) sp.set("limit", String(params.limit));
    return req<{ activity: ActivityLog[] }>(`/api/activity?${sp.toString()}`);
  },

  listTokens: () => req<{ tokens: ApiToken[]; has_env_token: boolean }>("/api/tokens"),
  createToken: (name: string) =>
    req<{ id: string; name: string; token: string; token_prefix: string; created_at: string }>(
      "/api/tokens",
      { method: "POST", body: JSON.stringify({ name }) }
    ),
  revokeToken: (id: string) =>
    req<{ ok: boolean }>(`/api/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, "zh-CN", { numeric: true, sensitivity: "base" });
}
