import { useSyncExternalStore } from "react";
import { fileUrl } from "./api";

/** One shared audio element so tapping through voice clips never plays two at once. */
let el: HTMLAudioElement | null = null;
let playing: string | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((s) => s());

function audio() {
  if (!el) {
    el = new Audio();
    el.preload = "none";
    el.addEventListener("ended", () => {
      playing = null;
      emit();
    });
    el.addEventListener("pause", () => {
      playing = null;
      emit();
    });
  }
  return el;
}

export function toggleAudio(assetId: string) {
  const a = audio();
  if (playing === assetId) {
    a.pause();
    return;
  }
  a.src = fileUrl(assetId);
  playing = assetId;
  emit();
  a.play().catch(() => {
    playing = null;
    emit();
  });
}

export function stopAudio() {
  if (el && playing) el.pause();
}

export function usePlayingAudio(): string | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => playing
  );
}
