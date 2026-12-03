import { AppError } from "./errors";

/**
 * Request bodies, never buffered past a cap (`req.json()`/`req.text()`/`req.formData()` would read any size in full).
 * A declared Content-Length over the cap is refused before anything is read; a body sent without one (chunked) stops
 * being read past the cap. Every API route reads its body through here (src/server/request-body.test.ts fails on a raw
 * `req.json()` under src/app/api). Mirrored in rust/crates/platform/src/request_body.rs.
 */

/** Default cap of a JSON (or URL-encoded, or text) body: the largest honest body of a default-capped route is under 4 KB. */
export const JSON_BODY_MAX_BYTES = 64 * 1024;
/**
 * Broadcasts (send and test): subject 200 + body 20,000 characters + up to 1,000 selected recipient ids. Worst honest case
 * (every character of the body 3 bytes in UTF-8, or 6 when JSON escapes it) ≈ 150 KB.
 */
export const BROADCAST_BODY_MAX_BYTES = 256 * 1024;
/** KYC provider webhook (signed, server to server): a full verification decision, tens of KB at most. */
export const KYC_WEBHOOK_MAX_BYTES = 1024 * 1024;

export function bodyTooLarge(): AppError {
  return new AppError("PAYLOAD_TOO_LARGE", "The request is too large.");
}

/** The body's bytes, at most `max` of them; past that `tooBig()` is thrown (by default 413 `PAYLOAD_TOO_LARGE`). */
export async function readCappedBytes(req: Request, max: number, tooBig: () => AppError = bodyTooLarge): Promise<Buffer<ArrayBuffer>> {
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > max)) throw tooBig();
  const chunks: Uint8Array[] = [];
  if (req.body) {
    const reader = req.body.getReader();
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        throw tooBig();
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks);
}

/** `await req.text()` (UTF-8, a leading BOM dropped), capped. */
export async function readText(req: Request, max = JSON_BODY_MAX_BYTES): Promise<string> {
  return new TextDecoder().decode(await readCappedBytes(req, max));
}

/** `await req.json()`, capped; a body that is not JSON is 400 `INVALID_JSON` (instead of an uncaught 500). */
export async function readJson(req: Request, max = JSON_BODY_MAX_BYTES): Promise<unknown> {
  const text = await readText(req, max);
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("INVALID_JSON", "The request body is not valid JSON.");
  }
}

/** For a route whose body is optional: anything that is not JSON reads as `{}`. An oversized body is still refused. */
export async function readOptionalJson(req: Request, max = JSON_BODY_MAX_BYTES): Promise<unknown> {
  const text = await readText(req, max);
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** `await req.formData()` (URL-encoded or multipart), capped. A body that is no form throws like `req.formData()`. */
export async function readForm(req: Request, max = JSON_BODY_MAX_BYTES, tooBig: () => AppError = bodyTooLarge): Promise<FormData> {
  const bytes = await readCappedBytes(req, max, tooBig);
  return new Response(bytes, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
}
