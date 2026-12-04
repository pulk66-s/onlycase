import type { Metadata } from "next";
import { VT323 } from "next/font/google";
import { Teletext } from "@/components/teletext/teletext";
import "@/components/teletext/teletext.css";

/** A bitmap terminal face, widened in CSS to the teletext cell. */
const cells = VT323({ subsets: ["latin"], weight: "400", variable: "--tt-font" });

export const metadata: Metadata = { title: "Télétexte", robots: { index: false, follow: false } };

/** Redesign demo, experimental, labelled as such by the design switch: the member experience as a teletext service, on the real API. */
export default function Page() {
  return (
    <div className={cells.variable}>
      <Teletext />
    </div>
  );
}
