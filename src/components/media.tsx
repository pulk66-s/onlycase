import type { MediaKind } from "@/lib/media";

/** A collectible's media: <img> for images and animated GIFs (stored as animated WebP), muted looping <video> for videos. */
export function Media({ src, kind, alt, className, thumb }: { src: string; kind: MediaKind; alt: string; className?: string; thumb?: boolean }) {
  if (kind === "video") {
    return <video src={src} className={className} aria-label={alt} muted loop playsInline autoPlay={!thumb} preload={thumb ? "metadata" : "auto"} />;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} className={className} loading={thumb ? "lazy" : undefined} decoding={thumb ? "async" : undefined} />;
}
