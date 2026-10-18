import { describe, expect, it } from "vitest";
import { HELP_PAGES, HELP_TEXT } from "@/components/help-content";

describe("help guide", () => {
  it("has every page written in every language", () => {
    const ids = HELP_PAGES.map((p) => p.id).sort();
    for (const text of Object.values(HELP_TEXT)) expect(Object.keys(text).sort()).toEqual(ids);
  });
  it("keeps the same structure in every language", () => {
    const shape = (id: string, locale: keyof typeof HELP_TEXT) =>
      HELP_TEXT[locale][id].sections.map((s) => [s.steps?.length ?? 0, s.facts?.length ?? 0, !!s.table, !!s.after]);
    for (const { id } of HELP_PAGES) expect({ id, shape: shape(id, "fr") }).toEqual({ id, shape: shape(id, "en") });
  });
});
