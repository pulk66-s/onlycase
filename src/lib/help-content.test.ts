import { describe, expect, it } from "vitest";
import { HELP_PAGES, HELP_TEXT, sectionShown } from "@/components/help-content";

describe("help guide", () => {
  it("has every page written in every language", () => {
    const ids = HELP_PAGES.map((p) => p.id).sort();
    for (const text of Object.values(HELP_TEXT)) expect(Object.keys(text).sort()).toEqual(ids);
  });
  it("keeps the same structure in every language", () => {
    const shape = (id: string, locale: keyof typeof HELP_TEXT) =>
      HELP_TEXT[locale][id].sections.map((s) => [s.steps?.length ?? 0, s.facts?.length ?? 0, !!s.table, !!s.after]);
    for (const { id } of HELP_PAGES) for (const l of ["fr", "es"] as const) expect({ id, l, shape: shape(id, l) }).toEqual({ id, l, shape: shape(id, "en") });
  });
  it("shows one version of « earning shards », depending on shardsOnDecraftOnly", () => {
    const earning = (on: boolean) => HELP_TEXT.fr.shards.sections.filter((s) => sectionShown(s, { shardsOnDecraftOnly: on }) && s.h === "Gagner des éclats");
    expect(earning(false)).toHaveLength(1);
    expect(earning(false)[0].facts![0]).toContain("Chaque doublon tiré vous rapporte");
    expect(earning(true)).toHaveLength(1);
    expect(earning(true)[0].facts![0]).toContain("Transforme-le en éclats");
    const es = (on: boolean) => HELP_TEXT.es.shards.sections.filter((s) => sectionShown(s, { shardsOnDecraftOnly: on }) && s.h === "Conseguir fragmentos");
    expect([es(false).length, es(true).length]).toEqual([1, 1]);
    expect(es(true)[0].facts![0]).toContain("Conviértelo en fragmentos");
  });
});
