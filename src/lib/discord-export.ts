import questsFr from "@/i18n/fr/quests";

/**
 * Files the Discord bot compiles in, generated from the site so the two never drift apart:
 * `rust/crates/discord/assets/quests-fr.json`, the French titles of the quests, the quest tree and the beta levels (keys: the English
 * titles of `src/lib/quests.ts`). Regenerate with `npm run discord:export`; `discord-export.test.ts` fails while stale.
 */
export const DISCORD_QUESTS_FR_PATH = "rust/crates/discord/assets/quests-fr.json";

export function discordQuestsFr(): Record<string, string> {
  return Object.fromEntries(Object.entries(questsFr).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export const discordQuestsFrJson = () => JSON.stringify(discordQuestsFr(), null, 1) + "\n";
