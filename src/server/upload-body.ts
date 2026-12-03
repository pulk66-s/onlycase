import type { AppError } from "./errors";

/** Room for the multipart envelope (boundaries, part headers, text fields) on top of the largest file a route accepts. */
export const MULTIPART_ENVELOPE_BYTES = 512 * 1024;

/**
 * `await req.formData()` for an upload route, without ever buffering more than `max` bytes: a declared Content-Length over
 * `max` is refused before anything is read, and a body sent without one (chunked) stops being read past `max`. Either way
 * the error `tooBig()` is thrown. A body that is not multipart still throws like `req.formData()` (500).
 * Mirrored in rust/crates/catalog/src/upload_body.rs (`read_upload`).
 */
export async function readUploadForm(req: Request, max: number, tooBig: () => AppError): Promise<FormData> {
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
  return new Response(new Uint8Array(Buffer.concat(chunks)), { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
}
