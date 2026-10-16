"use client";

import { useEffect, useRef, useState } from "react";
import type { MediaKind } from "@/lib/media";

/** A collectible's media: <img> for images and animated GIFs (stored as animated WebP), muted looping <video> for videos. */
export function Media({ src, kind, alt, className, thumb }: { src: string; kind: MediaKind; alt: string; className?: string; thumb?: boolean }) {
  if (kind === "video") {
    if (thumb) return <ThumbVideo src={src} className={className} alt={alt} />;
    return <video src={src} className={className} aria-label={alt} muted loop playsInline autoPlay preload="auto" />;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} loading={thumb ? "lazy" : undefined} decoding={thumb ? "async" : undefined} />;
}

/**
 * Video in a grid: <video> has no `loading="lazy"`, so the file is only requested once the tile nears the screen
 * (otherwise every video of a collection is fetched at once and holds the connections the thumbnails need).
 */
function ThumbVideo({ src, className, alt }: { src: string; className?: string; alt: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return <video ref={ref} src={near ? src : undefined} className={className} aria-label={alt} muted loop playsInline preload="metadata" />;
}
