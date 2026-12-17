import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DISCORD_HELP_LOCALES, discordHelp, discordHelpJson, discordHelpPath } from "./discord-help";

describe("help guide for the Discord assistant", () => {
  it.each(DISCORD_HELP_LOCALES)("%s is up to date (npm run discord:help)", (locale) => {
    expect(readFileSync(discordHelpPath(locale), "utf8")).toBe(discordHelpJson(locale));
  });

  it("has every page in both languages, in plain text", () => {
    for (const locale of DISCORD_HELP_LOCALES) {
      const pages = discordHelp(locale);
      expect(pages.length).toBeGreaterThan(10);
      expect(JSON.stringify(pages)).not.toContain("[[");
      expect(pages.find((p) => p.id === "trades")?.flags).toEqual(["trading"]);
    }
    expect(discordHelp("en").map((p) => p.id)).toEqual(discordHelp("fr").map((p) => p.id));
  });
});
