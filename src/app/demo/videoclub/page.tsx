import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Anton, Archivo_Narrow, Caveat_Brush, Monoton, VT323 } from "next/font/google";
import { Videoclub } from "@/components/videoclub/videoclub";
import "@/components/videoclub/videoclub.css";

/** Typefaces of the "Vidéoclub" demo: a fat condensed for box titles, a neon tube face, the VCR's on-screen display, a condensed text face, the boss's felt pen. */
const display = Anton({ subsets: ["latin"], weight: "400", variable: "--vc-display", preload: false });
const neon = Monoton({ subsets: ["latin"], weight: "400", variable: "--vc-neon", preload: false });
const osd = VT323({ subsets: ["latin"], weight: "400", variable: "--vc-osd", preload: false });
const body = Archivo_Narrow({ subsets: ["latin"], variable: "--vc-body", preload: false });
const hand = Caveat_Brush({ subsets: ["latin"], weight: "400", variable: "--vc-hand", preload: false });

export const metadata: Metadata = { title: "Vidéoclub", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience as a 90s neighbourhood video rental store, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className={`${display.variable} ${neon.variable} ${osd.variable} ${body.variable} ${hand.variable}`}>
      <Videoclub />
    </div>
  );
}
