// Writes the files the Discord bot compiles in (src/lib/discord-export.ts).
import { writeFileSync } from "node:fs";
import { DISCORD_QUESTS_FR_PATH, discordQuestsFrJson } from "../../src/lib/discord-export";

writeFileSync(DISCORD_QUESTS_FR_PATH, discordQuestsFrJson());
console.log(`wrote ${DISCORD_QUESTS_FR_PATH}`);
