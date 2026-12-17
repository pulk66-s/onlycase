// Writes the help guide read by the Discord assistant, in English and in French (src/lib/discord-help.ts).
import { writeFileSync } from "node:fs";
import { DISCORD_HELP_LOCALES, discordHelpJson, discordHelpPath } from "../../src/lib/discord-help";

for (const locale of DISCORD_HELP_LOCALES) {
  writeFileSync(discordHelpPath(locale), discordHelpJson(locale));
  console.log(`wrote ${discordHelpPath(locale)}`);
}
