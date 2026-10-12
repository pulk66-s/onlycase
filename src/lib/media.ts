export type MediaKind = "image" | "video";

/** Videos are stored as .mp4/.webm; everything else (images, animated GIFs converted to WebP) is an <img>. */
export const mediaKindOf = (storageKey: string): MediaKind => (/\.(mp4|webm)$/.test(storageKey) ? "video" : "image");
