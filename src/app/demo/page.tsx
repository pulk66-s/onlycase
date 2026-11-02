import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Archivo, Martian_Mono, Permanent_Marker } from "next/font/google";
import { Lab } from "@/components/lab/lab";
import "@/components/lab/lab.css";

/** Typefaces of the "Labo" redesign demo: a variable-width grotesk, a mono for film edge markings, a grease pencil. */
const sans = Archivo({ subsets: ["latin"], variable: "--lab-sans", axes: ["wdth"] });
const mono = Martian_Mono({ subsets: ["latin"], variable: "--lab-mono", axes: ["wdth"] });
const marker = Permanent_Marker({ subsets: ["latin"], weight: "400", variable: "--lab-marker" });

export const metadata: Metadata = { title: "Le Labo", robots: { index: false, follow: false } };

/** Redesign demo, development only: the whole member experience rethought as a photo lab, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className={`${sans.variable} ${mono.variable} ${marker.variable}`}>
      <Lab />
    </div>
  );
}
