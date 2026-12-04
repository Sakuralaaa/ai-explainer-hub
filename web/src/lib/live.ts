import { useEffect, useRef } from "react";
import { api } from "./api";
import type { Changes } from "./types";

/**
 * Light polling: every 10 s ask the server for its change counter (a few bytes).
 * Only when something changed do views refetch, and only the episodes that changed.
 * Paused while the tab is hidden.
 */
type Listener = (c: Changes) => void;
const listeners = new Set<Listener>();
let rev: number | undefined;
let timer: number | undefined;
let running = false;

async function tick(silent = false) {
  if (document.hidden && !silent) return;
  try {
    const c = await api.changes(rev);
    const first = rev === undefined;
    rev = c.rev;
    if (!first && !silent && c.changed) listeners.forEach((l) => l(c));
  } catch {
    // offline or logged out; try again next tick
  }
}

export function startLive(intervalMs = 10000) {
  if (running) return;
  running = true;
  tick();
  timer = window.setInterval(() => tick(), intervalMs);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void tick();
  });
}

export function stopLive() {
  running = false;
  if (timer) window.clearInterval(timer);
}

/** After our own writes (which the view already reloads), catch the counter up silently. */
export function nudgeLive() {
  void tick(true);
}

export function useLive(cb: Listener) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    const l: Listener = (c) => ref.current(c);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
}
