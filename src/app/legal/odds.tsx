import { connection } from "next/server";
import { getT } from "@/i18n/server";
import { caseCraftCost, parseDrawConfig, parseShardConfig, PITY_DISABLED } from "@/lib/draw/config";
import { parseTiers } from "@/lib/rarity";
import { prisma } from "@/server/db";
import { isEnabled } from "@/server/flags";
import { consolidated } from "@/server/stats";
import type { ReactNode } from "react";

const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 2 : 1)}\u00a0%`;

/** The foil paragraph of the odds: shown only while new draws can be foil (`foils` flag). */
export async function FoilOdds({ children }: { children: ReactNode }) {
  await connection();
  return (await isEnabled("foils")) ? children : null;
}

/** Published odds of every draw currently on sale, read from the real configuration (never typed by hand). */
export async function Odds() {
  await connection();
  const t = await getT();
  const cases = await prisma.case.findMany({
    where: { active: true, series: { status: "LIVE", creator: { active: true } } },
    orderBy: [{ series: { title: "asc" } }, { name: "asc" }],
    select: { name: true, drawConfig: true, series: { select: { title: true, rarities: true, shardConfig: true } } },
  });
  if (cases.length === 0) return <p>{t("No draw is currently on sale.")}</p>;
  return (
    <>
      {cases.map((k) => {
        const cfg = parseDrawConfig(k.drawConfig);
        const shards = parseShardConfig(k.series.shardConfig);
        const tiers = parseTiers(k.series.rarities);
        const real = consolidated(cfg).consolidatedRates;
        const pity = cfg.pity;
        return (
          <section key={`${k.series.title}/${k.name}`}>
            <h3>{k.series.title} · {k.name}</h3>
            <table>
              <thead><tr><th>{t("Rarity")}</th><th>{t("Base rate")}</th><th>{t("Actual rate with pity")}</th><th>{t("Shards per duplicate")}</th></tr></thead>
              <tbody>
                {tiers.map((t, i) => (
                  <tr key={t.key}><td>{t.label}</td><td>{pct(cfg.rates[i] ?? 0)}</td><td>{pct(real[i] ?? 0)}</td><td>{shards.perDuplicate[i] ?? 0}</td></tr>
                ))}
              </tbody>
            </table>
            <p>
              {t("Crafting this case costs {n} shards.", { n: caseCraftCost(cfg, shards) })}{" "}
              {pity.hard < PITY_DISABLED
                ? t("Pity: a {rarity} is guaranteed on opening {hard} without one (odds increase from opening {start}).", {
                    rarity: tiers[tiers.length - 1]?.label ?? "",
                    hard: pity.hard,
                    start: pity.softStart + 1,
                  })
                : t("This draw has no pity.")}
              {pity.rareEvery < PITY_DISABLED &&
                ` ${t("A {rarity} or better is guaranteed every {n} openings.", { rarity: tiers[pity.rareFrom ?? 2]?.label ?? t("rare"), n: pity.rareEvery })}`}
            </p>
          </section>
        );
      })}
    </>
  );
}
