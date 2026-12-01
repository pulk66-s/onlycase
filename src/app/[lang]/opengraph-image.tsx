import { asLocale } from "@/i18n/config";
import { translate } from "@/i18n/translate";
import { OG_SIZE, ogCard } from "@/lib/og-card";

type Props = { params: Promise<{ lang: string }> };

export async function generateImageMetadata({ params }: Props) {
  const locale = asLocale((await params).lang);
  return [{ id: "card", alt: translate(locale, "OnlyCase: open photo cases from your favourite creators"), size: OG_SIZE, contentType: "image/png" }];
}

/** Link preview of the pages of a language, in that language. */
export default async function Image({ params }: Props) {
  const locale = asLocale((await params).lang);
  const t = (key: string) => translate(locale, key);
  return ogCard({
    tagline: t("Open a case. Collect the photo."),
    sub: t("Creators publish their collections · provably fair draws · trading"),
    tiers: t("Common · Uncommon · Rare · Epic · Legendary").split(" · "),
  });
}
