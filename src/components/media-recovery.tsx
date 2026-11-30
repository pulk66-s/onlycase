"use client";

import { useEffect } from "react";
import { retryGuard, signedPhotoOf } from "@/lib/media-recovery";

/**
 * Signed photo URLs (flag `privateMedia`) expire 1 to 2 hours after a page got them. Any page left open longer (studio, trades,
 * moderation, an opening's result, the demo skins…) would then show broken images, and a video seeking past the expiry would
 * stop. This listener, mounted once in the root layout, catches the error of any <img>/<video> showing a signed photo URL,
 * asks the server for a fresh URL (GET /api/photos/:id/url) and swaps it in, keeping a video's position. One retry per URL:
 * a URL that fails again (photo taken down, session over…) is left as is. Plain URLs (flag off) are never touched.
 */
export function MediaRecovery() {
  useEffect(() => {
    const guard = retryGuard();
    const onError = (e: Event) => {
      const el = e.target;
      const media = el instanceof HTMLSourceElement ? el.parentElement : el;
      if (!(media instanceof HTMLImageElement) && !(media instanceof HTMLVideoElement)) return;
      const src = el instanceof HTMLSourceElement ? el.src : media.currentSrc || media.src;
      const photo = signedPhotoOf(src);
      if (!photo || !guard.claim(src)) return;
      const qs = photo.size === "thumb" ? "?size=thumb" : "";
      fetch(`/api/photos/${photo.id}/url${qs}`, { credentials: "same-origin" })
        .then((r) => (r.ok ? (r.json() as Promise<{ url: string }>) : null))
        .then((body) => {
          if (!body?.url || body.url === src) return;
          guard.remember(new URL(body.url, location.href).href);
          if (media instanceof HTMLVideoElement) {
            const { currentTime, paused } = media;
            media.src = body.url;
            media.addEventListener("loadedmetadata", () => {
              media.currentTime = currentTime;
              if (!paused) void media.play().catch(() => {});
            }, { once: true });
          } else {
            media.src = body.url;
          }
        })
        .catch(() => {});
    };
    // Media errors don't bubble: listen in the capture phase.
    document.addEventListener("error", onError, true);
    return () => document.removeEventListener("error", onError, true);
  }, []);
  return null;
}
