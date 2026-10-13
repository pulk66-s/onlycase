import { connection } from "next/server";
import { caseCraftCost, parseDrawConfig, parseShardConfig, PITY_DISABLED } from "@/lib/draw/config";
import { parseTiers } from "@/lib/rarity";
import { prisma } from "@/server/db";
import { consolidated } from "@/server/stats";

const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 2 : 1)} %`;

/** Published odds of every draw currently on sale, read from the real configuration (never typed by hand). */
export async function Odds() {
  await connection();
  const cases = await prisma.case.findMany({
    where: { active: true, series: { status: "LIVE", creator: { active: true } } },
    orderBy: [{ series: { title: "asc" } }, { name: "asc" }],
    select: { name: true, drawConfig: true, series: { select: { title: true, rarities: true, shardConfig: true } } },
  });
  if (cases.length === 0) return <p>No draw is currently on sale.</p>;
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
              <thead><tr><th>Rarity</th><th>Base rate</th><th>Actual rate with pity</th><th>Shards per duplicate</th></tr></thead>
              <tbody>
                {tiers.map((t, i) => (
                  <tr key={t.key}><td>{t.label}</td><td>{pct(cfg.rates[i] ?? 0)}</td><td>{pct(real[i] ?? 0)}</td><td>{shards.perDuplicate[i] ?? 0}</td></tr>
                ))}
              </tbody>
            </table>
            <p>
              Crafting this case costs {caseCraftCost(cfg, shards)} shards.{" "}
              {pity.hard < PITY_DISABLED
                ? `Pity: a ${tiers[tiers.length - 1]?.label} is guaranteed on opening ${pity.hard} without one (odds increase from opening ${pity.softStart + 1}).`
                : "This draw has no pity."}
              {pity.rareEvery < PITY_DISABLED && ` A ${tiers[pity.rareFrom ?? 2]?.label ?? "rare"} or better is guaranteed every ${pity.rareEvery} openings.`}
            </p>
          </section>
        );
      })}
    </>
  );
}
