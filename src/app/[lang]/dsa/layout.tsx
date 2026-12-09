import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isEnabled } from "@/server/flags";
import LegalLayout from "../legal/layout";

/**
 * Same frame as the legal pages (header, legal menu, draft notice, footer). The DSA pages only exist while the `dsa` flag is
 * on (read at request time): off, `/dsa` and `/dsa/complaint` answer 404.
 */
export default async function DsaLayout({ children, params }: LayoutProps<"/[lang]/dsa">) {
  await connection();
  if (!(await isEnabled("dsa"))) notFound();
  return <LegalLayout params={params}>{children}</LegalLayout>;
}
