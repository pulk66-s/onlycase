import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { VT323 } from "next/font/google";
import { Teletext } from "@/components/teletext/teletext";
import "@/components/teletext/teletext.css";

/** A bitmap terminal face, widened in CSS to the teletext cell. */
const cells = VT323({ subsets: ["latin"], weight: "400", variable: "--tt-font" });

export const metadata: Metadata = { title: "Télétexte", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience as a teletext service, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className={cells.variable}>
      <Teletext />
    </div>
  );
}
