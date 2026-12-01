import { z } from "zod";
import { MAX_ACCOUNTS, MAX_CONVERSATIONS, MAX_SHORT, MAX_TEXT, REQUESTED_DATA, REQUISITION_STATUSES } from "./legal";

/** Body of `POST /api/admin/requisitions` and `PUT /api/admin/requisitions/[id]`. */
export const requisitionBody = z.object({
  authority: z.string().max(MAX_SHORT),
  reference: z.string().max(MAX_SHORT),
  receivedAt: z.string().max(40),
  subject: z.string().max(MAX_TEXT),
  dataConcerned: z.string().max(MAX_TEXT).default(""),
  accounts: z.array(z.string().max(200)).max(MAX_ACCOUNTS).default([]),
  conversations: z.array(z.string().max(40)).max(MAX_CONVERSATIONS).default([]),
  requested: z.array(z.enum(REQUESTED_DATA)).max(REQUESTED_DATA.length).default([]),
  deadline: z.string().max(40).nullish(),
  confidential: z.boolean().optional(),
  responseText: z.string().max(MAX_TEXT).nullish(),
  respondedAt: z.string().max(40).nullish(),
  status: z.enum(REQUISITION_STATUSES).optional(),
});
