import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DISCORD_QUESTS_FR_PATH, discordQuestsFr, discordQuestsFrJson } from "./discord-export";
import { LEVELS, QUEST_CATALOG, QUEST_TREE } from "./quests";

describe("files exported to the Discord bot", () => {
  it("quests-fr.json is up to date (npm run discord:export)", () => {
    expect(readFileSync(DISCORD_QUESTS_FR_PATH, "utf8")).toBe(discordQuestsFrJson());
  });

  it("translates every quest and every level", () => {
    const fr = discordQuestsFr();
    for (const q of QUEST_CATALOG) expect(fr[q.title], q.title).toBeTruthy();
    for (const l of LEVELS) expect(fr[l.title], l.title).toBeTruthy();
    for (const q of QUEST_TREE) expect(fr[q.title], q.title).toBeTruthy();
  });
});
