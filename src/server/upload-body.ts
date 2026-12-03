import type { AppError } from "./errors";
import { readForm } from "./request-body";

/** Room for the multipart envelope (boundaries, part headers, text fields) on top of the largest file a route accepts. */
export const MULTIPART_ENVELOPE_BYTES = 512 * 1024;

/**
 * `await req.formData()` for an upload route, without ever buffering more than `max` bytes: a declared Content-Length over
 * `max` is refused before anything is read, and a body sent without one (chunked) stops being read past `max`. Either way
 * the error `tooBig()` is thrown. A body that is not multipart still throws like `req.formData()` (500).
 * The capped read is src/server/request-body.ts's. Mirrored in rust/crates/catalog/src/upload_body.rs (`read_upload`).
 */
export async function readUploadForm(req: Request, max: number, tooBig: () => AppError): Promise<FormData> {
  return readForm(req, max, tooBig);
}
