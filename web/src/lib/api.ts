import type { ActivityLog, ApiToken, Asset, Changes, Comment, Episode, PlatformId, PublishKit, PublishOverview, SearchModel, SearchResult, SearchSettings, Series, StageMeta } from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    let msg = `请求失败（${res.status}）`;
    try {
      const data = await res.json();
      if (data?.detail) msg = typeof data.detail === "string" ? data.detail : msg;
    } catch {
      // not json
    }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

const enc = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const api = {
  authStatus: () =>
    req<{ authenticated: boolean; actor: string | null; stages: StageMeta[] }>("/api/auth/status"),
  login: (password: string) => req<{ ok: boolean }>("/api/auth/login", json("POST", { password })),
  logout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  changes: (since?: number) => req<Changes>(since === undefined ? "/api/changes" : `/api/changes?since=${since}`),

  listSeries: () => req<{ series: Series[] }>("/api/series"),
  getSeries: (id: string) => req<Series>(`/api/series/${enc(id)}`),
  createSeries: (payload: { id: string; name: string; description?: string; user_style_md?: string }) =>
    req<Series>("/api/series", json("POST", { ...payload, create_only: true })),
  patchSeries: (id: string, payload: Partial<Pick<Series, "name" | "description" | "config" | "user_style_md">>) =>
    req<Series>(`/api/series/${enc(id)}`, json("PATCH", payload)),
  deleteSeries: (id: string) => req<{ ok: boolean }>(`/api/series/${enc(id)}`, { method: "DELETE" }),

  listEpisodes: (seriesId?: string) =>
    req<{ episodes: Episode[] }>(seriesId ? `/api/episodes?series_id=${enc(seriesId)}` : "/api/episodes"),
  getEpisode: (ref: string, seriesId?: string) =>
    req<Episode>(`/api/episodes/${enc(ref)}?include_docs=false${seriesId ? `&series_id=${enc(seriesId)}` : ""}`),
  getDocs: (id: string, keys?: string[]) =>
    req<{ docs: Record<string, string> }>(
      `/api/episodes/${enc(id)}/docs${keys?.length ? `?keys=${enc(keys.join(","))}` : ""}`
    ),
  createEpisode: (payload: { series_id: string; slug: string; title: string; episode_no?: number }) =>
    req<Episode>("/api/episodes", json("POST", payload)),
  patchEpisode: (id: string, payload: Record<string, unknown>) =>
    req<Episode>(`/api/episodes/${enc(id)}`, json("PATCH", payload)),
  deleteEpisode: (id: string) => req<{ ok: boolean }>(`/api/episodes/${enc(id)}`, { method: "DELETE" }),
  releaseEpisode: (id: string) => req<Episode>(`/api/episodes/${enc(id)}/release`, json("POST", {})),

  listComments: (id: string) => req<{ comments: Comment[] }>(`/api/episodes/${enc(id)}/comments`),
  addComment: (id: string, payload: { t_seconds: number; text: string; video_asset_id?: string; video_label?: string }) =>
    req<Comment>(`/api/episodes/${enc(id)}/comments`, json("POST", payload)),
  patchComment: (id: string, payload: { status?: "open" | "resolved"; text?: string }) =>
    req<Comment>(`/api/comments/${enc(id)}`, json("PATCH", payload)),
  deleteComment: (id: string) => req<{ ok: boolean }>(`/api/comments/${enc(id)}`, { method: "DELETE" }),

  uploadAsset: (p: {
    file: File;
    scope: "series" | "episode";
    series_id: string;
    episode_id?: string;
    logical_path: string;
    category?: string;
  }) => {
    const fd = new FormData();
    fd.append("file", p.file);
    fd.append("scope", p.scope);
    fd.append("series_id", p.series_id);
    fd.append("logical_path", p.logical_path);
    if (p.episode_id) fd.append("episode_id", p.episode_id);
    if (p.category) fd.append("category", p.category);
    fd.append("meta_json", JSON.stringify({ uploaded_from: "web" }));
    return req<Asset>("/api/assets/upload", { method: "POST", body: fd });
  },
  activateAsset: (id: string) => req<Asset>(`/api/assets/${enc(id)}/activate`, { method: "POST" }),
  reviewAsset: (id: string, review_status: string, review_note = "") =>
    req<Asset>(`/api/assets/${enc(id)}/review`, json("PATCH", { review_status, review_note })),
  batchReview: (asset_ids: string[], review_status: string) =>
    req<{ updated: number }>("/api/assets/batch-review", json("POST", { asset_ids, review_status })),
  deleteAsset: (id: string) => req<{ ok: boolean }>(`/api/assets/${enc(id)}`, { method: "DELETE" }),

  listActivity: (episodeId: string, limit = 40) =>
    req<{ activity: ActivityLog[] }>(`/api/activity?episode_id=${enc(episodeId)}&limit=${limit}`),

  listTokens: () => req<{ tokens: ApiToken[] }>("/api/tokens"),
  createToken: (name: string) => req<{ token: string; name: string }>("/api/tokens", json("POST", { name })),
  revokeToken: (id: string) => req<{ ok: boolean }>(`/api/tokens/${enc(id)}`, { method: "DELETE" }),

  searchSettings: () => req<SearchSettings>("/api/search/settings"),
  saveSearchSettings: (p: Partial<{ base_url: string; api_key: string; clear_key: boolean; model: string; system_prompt: string; timeout_sec: number }>) =>
    req<SearchSettings>("/api/search/settings", json("PUT", p)),
  searchModels: (p: { base_url?: string; api_key?: string } = {}) =>
    req<{ models: SearchModel[]; count: number; selected: string }>("/api/search/models", json("POST", p)),
  searchTest: (p: { base_url?: string; api_key?: string; model?: string } = {}) =>
    req<{ ok: boolean; message: string; model_found: boolean }>("/api/search/test", json("POST", p)),
  search: (p: { query: string; claim?: string }) => req<SearchResult>("/api/search", json("POST", p)),

  publish: (id: string) => req<PublishOverview>(`/api/episodes/${enc(id)}/publish`),
  savePublishKit: (id: string, platform: PlatformId, kit: Partial<PublishKit>) =>
    req<PublishOverview>(`/api/episodes/${enc(id)}/publish/${platform}`, json("PUT", kit)),
  makeCovers: (id: string, ratios?: string[], force = false) =>
    req<{ generated: { ratio: string; auto: string }[]; skipped: { ratio: string; reason: string }[]; overview: PublishOverview }>(
      `/api/episodes/${enc(id)}/publish-covers`,
      json("POST", { ratios, force })
    ),
  addPublishRecord: (id: string, p: { platform: PlatformId; url?: string; published_at?: string; note?: string }) =>
    req<PublishOverview>(`/api/episodes/${enc(id)}/publish-records`, json("POST", p)),
  deletePublishRecord: (recordId: string) => req<PublishOverview>(`/api/publish-records/${enc(recordId)}`, { method: "DELETE" }),
};

export const fileUrl = (id: string) => `/files/${enc(id)}`;
export const downloadUrl = (id: string) => `/files/${enc(id)}?download=true`;
export const thumbUrl = (id: string, w = 480) => `/files/${enc(id)}/thumb?w=${w}`;
export const exportZipUrl = (episodeId: string, withVideo: boolean) =>
  `/api/episodes/${enc(episodeId)}/export-zip${withVideo ? "?include_video=true" : ""}`;
