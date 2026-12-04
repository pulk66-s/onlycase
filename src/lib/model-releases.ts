import { z } from "./zod";

/**
 * People depicted and model releases (flag `modelReleases`, docs/MODEL_RELEASES.md): the rules shared by the studio and the
 * server. The attestation text is versioned: change the text → change the version, and the server stores the new text
 * word for word (ReleaseAttestationText) the first time a creator accepts it.
 */
export const ATTESTATION_VERSION = "2026-12-04";
export const ATTESTATION_TEXT =
  "I certify that I hold all rights to these photos, that every person listed is an adult and has given their written consent to this publication, and that nobody else can be recognized in them.";

export const MAX_DEPICTED = 20;
export const MAX_ALIAS = 60;
export const MAX_RELEASE_BYTES = 10 * 1024 * 1024;
/** Largest upload request accepted for a release: the file plus room for the multipart envelope (checked before parsing). */
export const MAX_RELEASE_REQUEST_BYTES = MAX_RELEASE_BYTES + 512 * 1024;

/** Request shape of a list of people depicted (the server checks the rest: aliases, one "me", all adults who consented). */
export const depictedSchema = z.array(z.object({
  id: z.string().max(40).optional(),
  alias: z.string().max(200),
  isCreator: z.boolean(),
  adult: z.boolean(),
  consent: z.boolean(),
})).max(100);
export type DepictedInput = z.infer<typeof depictedSchema>[number];

export type ReleaseMime = "application/pdf" | "image/jpeg" | "image/png";
export const RELEASE_EXT: Record<ReleaseMime, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

/** The container from its first bytes (never the file name or the declared type): PDF, JPEG or PNG, else null. */
export function sniffRelease(b: Uint8Array): ReleaseMime | null {
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return "application/pdf";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= 8 && png.every((x, i) => b[i] === x)) return "image/png";
  return null;
}
