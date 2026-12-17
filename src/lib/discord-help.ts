import { HELP_PAGES, HELP_TEXT } from "@/components/help-content";

export const DISCORD_HELP_LOCALES = ["en", "fr"] as const;
export type DiscordHelpLocale = (typeof DISCORD_HELP_LOCALES)[number];

/**
 * The help guide as the Discord assistant reads it, in English and in French (`rust/crates/discord/assets/help-*.json`,
 * compiled into the bot). The bot keeps only the pages and sections whose flags are on, like the site does. Regenerate with
 * `npm run discord:help` after changing the guide; `discord-help.test.ts` fails while the file is stale.
 */
export type DiscordHelpSection = {
  h: string;
  lines: string[];
  flags?: string[];
  unlessFlags?: string[];
};
export type DiscordHelpPage = {
  id: string;
  group: string;
  flags?: string[];
  title: string;
  lede: string;
  where: string;
  sections: DiscordHelpSection[];
  note?: string;
};

/** `[[Button]]` → "Button" (the bot writes for Discord, where the site's button style does not exist). */
const plain = (s: string) => s.replace(/\[\[(.+?)\]\]/g, "“$1”");

export function discordHelp(locale: DiscordHelpLocale): DiscordHelpPage[] {
  const texts = HELP_TEXT[locale];
  return HELP_PAGES.map((meta) => {
    const t = texts[meta.id];
    if (!t) throw new Error(`help page ${meta.id} has no ${locale} text`);
    return {
      id: meta.id,
      group: meta.group,
      ...(meta.flags ? { flags: [...meta.flags] } : {}),
      title: t.title,
      lede: plain(t.lede),
      where: plain(t.where),
      sections: t.sections.map((s) => {
        const lines: string[] = [];
        s.steps?.forEach(([step, detail], i) => lines.push(`${i + 1}. ${plain(step)}${detail ? ` (${plain(detail)})` : ""}`));
        if (s.after) lines.push(plain(s.after));
        s.facts?.forEach((f) => lines.push(`- ${plain(f)}`));
        if (s.table) {
          lines.push(`| ${s.table.head.join(" | ")} |`);
          s.table.rows.forEach((r) => lines.push(`| ${r.cells.map(plain).join(" | ")} |`));
        }
        return {
          h: plain(s.h),
          lines,
          ...(s.flags ? { flags: [...s.flags] } : {}),
          ...(s.unlessFlags ? { unlessFlags: [...s.unlessFlags] } : {}),
        };
      }),
      ...(t.note ? { note: plain(t.note) } : {}),
    };
  });
}

export const discordHelpPath = (locale: DiscordHelpLocale) => `rust/crates/discord/assets/help-${locale}.json`;
export const discordHelpJson = (locale: DiscordHelpLocale) => JSON.stringify(discordHelp(locale), null, 1) + "\n";
