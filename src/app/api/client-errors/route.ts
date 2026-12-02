import { handleClientError } from "@/server/client-errors";
import { handle } from "@/server/http";

/** Browser error reports (flag `clientErrors`, src/server/client-errors.ts). */
export const POST = handle(handleClientError);
