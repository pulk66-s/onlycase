import type { Metadata } from "next";
import { JetBrains_Mono } from "next/font/google";
import { Irc } from "@/components/irc/irc";
import "@/components/irc/irc.css";

/** The buffer's typeface: a terminal mono with the block elements the bot's banners are drawn with. */
const mono = JetBrains_Mono({ subsets: ["latin", "latin-ext"], variable: "--irc-font" });

export const metadata: Metadata = { title: "OnlyCase Relay Chat", robots: { index: false, follow: false } };

/** Redesign demo, experimental, labelled as such by the design switch: OnlyCase as an IRC network, one channel per case and a dealer bot, on the real API. */
export default function Page() {
  return (
    <div className={mono.variable}>
      <Irc />
    </div>
  );
}
