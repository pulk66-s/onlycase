import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Abril_Fatface, Anton, Black_Ops_One, Bungee, Caveat_Brush, Playfair_Display, Rock_Salt, Rubik_Mono_One, Sedgwick_Ave_Display, Special_Elite, Stardos_Stencil } from "next/font/google";
import { Zine } from "@/components/zine/zine";
import "@/components/zine/zine.css";

/** Typefaces of the "Fanzine" demo: a typewriter for the body, two hands (marker and felt pen), a stencil, a graffiti tag, and the cut-out letters of the headlines. */
const type = Special_Elite({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--z-type" });
const mono = Rubik_Mono_One({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--z-mono" });
const marker = Rock_Salt({ subsets: ["latin"], weight: "400", variable: "--z-marker" });
const pen = Caveat_Brush({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--z-pen" });
const stencil = Stardos_Stencil({ subsets: ["latin"], weight: "700", variable: "--z-stencil", preload: false });
const tag = Sedgwick_Ave_Display({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--z-tag", preload: false });
const r1 = Anton({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--z-r1" });
const r2 = Abril_Fatface({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--z-r2" });
const r3 = Bungee({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--z-r3" });
const r4 = Playfair_Display({ subsets: ["latin", "latin-ext"], weight: "900", style: "italic", variable: "--z-r4" });
const r5 = Black_Ops_One({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--z-r5" });

export const metadata: Metadata = { title: "Fanzine", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience as a photocopied punk fanzine, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  const fonts = [type, mono, marker, pen, stencil, tag, r1, r2, r3, r4, r5].map((f) => f.variable).join(" ");
  return (
    <div className={fonts}>
      <Zine />
    </div>
  );
}
