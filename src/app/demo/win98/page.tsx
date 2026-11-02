import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { VT323 } from "next/font/google";
import { Win98 } from "@/components/win98/desktop";
import "@/components/win98/win98.css";

/** VGA-like mono for Notepad and the blue screen; the chrome uses the system's Tahoma or Arial, as the era did. */
const vga = VT323({ subsets: ["latin", "latin-ext"], weight: "400", variable: "--w98-vga" });

export const metadata: Metadata = { title: "OnlyCase 98", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience as a late-90s desktop, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className={vga.variable}>
      <Win98 />
    </div>
  );
}
