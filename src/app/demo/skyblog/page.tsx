import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Bowlby_One, Comic_Neue, Pixelify_Sans } from "next/font/google";
import { Skyblog } from "@/components/skyblog/skyblog";
import "@/components/skyblog/skyblog.css";

/** Typefaces of the "Skyblog" demo: the body every teen blog had, a pixel face for the chrome, a fat one for WordArt. */
const comic = Comic_Neue({ subsets: ["latin"], weight: ["400", "700"], style: ["normal", "italic"], variable: "--skb-comic" });
const pixel = Pixelify_Sans({ subsets: ["latin"], variable: "--skb-pixel" });
const fat = Bowlby_One({ subsets: ["latin"], weight: "400", variable: "--skb-fat" });

export const metadata: Metadata = { title: "Skyblog", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience as a 2006 teen blog platform, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className={`${comic.variable} ${pixel.variable} ${fat.variable}`}>
      <Skyblog />
    </div>
  );
}
