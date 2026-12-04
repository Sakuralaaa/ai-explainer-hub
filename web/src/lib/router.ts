import { useEffect, useSyncExternalStore } from "react";

/**
 * Tiny hash router: #/ (成片库), #/series/<id>, #/ep/<id>?tab=…&v=…&t=…
 * Hash routing needs no server rewrite rules and keeps refresh / bookmarks working.
 */
export type Route =
  | { name: "home"; query: URLSearchParams }
  | { name: "series"; id: string; query: URLSearchParams }
  | { name: "episode"; id: string; query: URLSearchParams };

function parse(hash: string): Route {
  const raw = hash.replace(/^#/, "") || "/";
  const [path, qs = ""] = raw.split("?");
  const query = new URLSearchParams(qs);
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "series" && parts[1]) return { name: "series", id: parts[1], query };
  if (parts[0] === "ep" && parts[1]) return { name: "episode", id: parts[1], query };
  return { name: "home", query };
}

function subscribe(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

const getHash = () => window.location.hash;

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
  home: (series?: string) => href("/", { s: series }),
  series: (id: string) => href(`/series/${encodeURIComponent(id)}`),
  episode: (id: string, query?: Record<string, string | number | undefined>) =>
    href(`/ep/${encodeURIComponent(id)}`, query),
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
