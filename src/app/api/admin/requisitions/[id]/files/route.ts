import { requireRequisitionAccess } from "@/server/auth";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { addRequisitionFile } from "@/server/legal";
import { MAX_LEGAL_FILE_BYTES } from "@/server/storage";

/** Attaches a file to a requisition (multipart `file`: PDF, JPEG or PNG, 20 MB at most), stored privately (super admin). */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/requisitions/[id]/files">) => {
  const admin = await requireRequisitionAccess();
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) throw new AppError("INVALID_INPUT", "Choose a file.");
  if (file.size > MAX_LEGAL_FILE_BYTES) throw new AppError("INVALID_INPUT", "File is empty or too large (20 MB maximum).");
  return Response.json(await addRequisitionFile(admin.id, (await ctx.params).id, { name: file.name, data: Buffer.from(await file.arrayBuffer()) }));
});
