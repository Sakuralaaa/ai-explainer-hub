import { useState } from "react";
import { ImageOff } from "lucide-react";
import { thumbUrl } from "../lib/api";

/** Lazy, small preview served by the thumbnail endpoint (never the full-size original). */
export function Thumb({
  id,
  alt,
  width = 480,
  fit = "cover",
  className = "",
  checker = false,
}: {
  id: string;
  alt: string;
  width?: number;
  fit?: "cover" | "contain";
  className?: string;
  checker?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className={`flex items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-muted)] ${className}`}>
        <ImageOff className="h-5 w-5" />
      </div>
    );
  }
  return (
    <img
      src={thumbUrl(id, width)}
      srcSet={`${thumbUrl(id, width)} 1x, ${thumbUrl(id, Math.min(width * 2, 1280))} 2x`}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      className={`${fit === "cover" ? "object-cover" : "object-contain"} ${checker ? "checkerboard" : "bg-[var(--bg-subtle)]"} ${className}`}
    />
  );
}
