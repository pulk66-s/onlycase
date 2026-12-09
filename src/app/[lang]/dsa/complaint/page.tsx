import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ComplaintForm } from "@/components/report";
import { getT } from "@/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  // The address carries a token: never sent to another site as a Referer.
  return { title: t("Contest a moderation decision"), robots: { index: false }, referrer: "no-referrer" };
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Internal complaint (DSA art. 20), opened from the link of a decision e-mail: `?s=<statement>` or `?n=<notice>`, and `&t=<token>`. */
export default function ComplaintPage({ searchParams }: PageProps<"/[lang]/dsa/complaint">) {
  return (
    <Suspense fallback={<p className="updated">…</p>}>
      <ComplaintDoc searchParams={searchParams} />
    </Suspense>
  );
}

async function ComplaintDoc({ searchParams }: { searchParams: PageProps<"/[lang]/dsa/complaint">["searchParams"] }) {
  const [t, q] = await Promise.all([getT(), searchParams]);
  const s = one(q.s), n = one(q.n), token = one(q.t);
  return (
    <article className="legal-doc">
      <h1>{t("Contest a moderation decision")}</h1>
      <p>
        {t("You can contest a decision within 6 months, free of charge. A moderator reviews your complaint and e-mails you a reasoned answer; a decision found to be wrong is reversed.")}{" "}
        <Link href="/dsa">{t("How we handle reports")}</Link>
      </p>
      {(s || n) && token
        ? <ComplaintForm kind={s ? "s" : "n"} id={(s || n).slice(0, 100)} token={token.slice(0, 200)} />
        : <p className="auth-msg error" role="alert">{t("This link is invalid or has expired.")}</p>}
    </article>
  );
}
