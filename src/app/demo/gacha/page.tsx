import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Dela_Gothic_One, DotGothic16, Hachi_Maru_Pop, Zen_Maru_Gothic } from "next/font/google";
import { Gacha } from "@/components/gacha/gacha";
import "@/components/gacha/gacha.css";

/** Typefaces of the "Gachapon" demo: a fat poster gothic, a dot-matrix for tickets, a felt-pen for the POP signs, a soft gothic for text. */
const display = Dela_Gothic_One({ subsets: ["latin"], weight: "400", variable: "--g-display", preload: false });
const dot = DotGothic16({ subsets: ["latin"], weight: "400", variable: "--g-dot", preload: false });
const pop = Hachi_Maru_Pop({ subsets: ["latin"], weight: "400", variable: "--g-pop", preload: false });
const body = Zen_Maru_Gothic({ subsets: ["latin"], weight: ["500", "700", "900"], variable: "--g-body", preload: false });

export const metadata: Metadata = { title: "Gachapon", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience as a late-night aisle of capsule machines, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className={`${display.variable} ${dot.variable} ${pop.variable} ${body.variable}`}>
      <Gacha />
    </div>
  );
}
