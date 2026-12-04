import { useEffect, useSyncExternalStore } from "react";

/**
 * Tiny hash router, three levels:
 *   #/                         项目列表
 *   #/s/<seriesId>             项目页（分集封面墙 / 系列素材 / 风格说明）
 *   #/s/<seriesId>/e/<slug>    分集页（默认是成品播放器）?tab=…&v=…&t=…
 * Old links (#/?s=…, #/series/<id>, #/ep/<id>) are redirected.
 * Hash routing needs no server rewrite rules and keeps refresh / bookmarks working.
 */
export type Route =
  | { name: "home"; query: URLSearchParams }
  | { name: "series"; id: string; query: URLSearchParams }
  | { name: "episode"; seriesId: string; slug: string; query: URLSearchParams }
  | { name: "legacyEpisode"; id: string; query: URLSearchParams };

function parse(hash: string): Route {
  const raw = hash.replace(/^#/, "") || "/";
  const [path, qs = ""] = raw.split("?");
  const query = new URLSearchParams(qs);
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "s" && parts[1] && parts[2] === "e" && parts[3])
    return { name: "episode", seriesId: parts[1], slug: parts[3], query };
  if (parts[0] === "s" && parts[1]) return { name: "series", id: parts[1], query };
  // legacy links
  if (parts[0] === "series" && parts[1]) return { name: "series", id: parts[1], query };
  if (parts[0] === "ep" && parts[1]) return { name: "legacyEpisode", id: parts[1], query };
  if (parts.length === 0 && query.get("s")) return { name: "series", id: query.get("s")!, query: new URLSearchParams() };
  return { name: "home", query };
}

/** Canonical hash for a route that arrived through an old-style link, or null. */
export function legacyRedirect(hash: string): string | null {
  const raw = hash.replace(/^#/, "") || "/";
  const [path, qs = ""] = raw.split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "series" && parts[1]) return href(`/s/${encodeURIComponent(parts[1])}`, Object.fromEntries(new URLSearchParams(qs)));
  if (parts.length === 0 && new URLSearchParams(qs).get("s")) return paths.series(new URLSearchParams(qs).get("s")!);
  return null;
}

function subscribe(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

const getHash = () => window.location.hash;

export function useLegacyRedirect() {
  const hash = useSyncExternalStore(subscribe, getHash, getHash);
  useEffect(() => {
    const to = legacyRedirect(hash);
    if (to) navigate(to, true);
  }, [hash]);
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, getHash, getHash);
  return parse(hash);
}

export function href(path: string, query?: Record<string, string | number | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  const s = qs.toString();
  return `#${path}${s ? `?${s}` : ""}`;
}

export const paths = {
  home: () => href("/"),
  series: (id: string, query?: Record<string, string | number | undefined>) => href(`/s/${encodeURIComponent(id)}`, query),
  episode: (ep: { series_id: string; slug: string }, query?: Record<string, string | number | undefined>) =>
    href(`/s/${encodeURIComponent(ep.series_id)}/e/${encodeURIComponent(ep.slug)}`, query),
};

export function navigate(to: string, replace = false) {
  if (replace) {
    history.replaceState(null, "", to);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    window.location.hash = to.replace(/^#/, "");
  }
}

/** Update query keys on the current route without adding a history entry. */
export function setQuery(patch: Record<string, string | number | undefined | null>) {
  const raw = window.location.hash.replace(/^#/, "") || "/";
  const [path, qs = ""] = raw.split("?");
  const q = new URLSearchParams(qs);
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null || v === "") q.delete(k);
    else q.set(k, String(v));
  }
  const s = q.toString();
  navigate(`#${path}${s ? `?${s}` : ""}`, true);
}

export function useScrollTopOnChange(key: string) {
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [key]);
}
