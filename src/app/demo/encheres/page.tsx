import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Bodoni_Moda, Instrument_Sans } from "next/font/google";
import { Vente } from "@/components/encheres/vente";
import "@/components/encheres/vente.css";

/** Typefaces of the "Salle des ventes" demo: a Didone with optical sizes for the catalogue, a quiet grotesk for small capitals and figures. */
const serif = Bodoni_Moda({ subsets: ["latin"], variable: "--v-serif", axes: ["opsz"], style: ["normal", "italic"] });
const sans = Instrument_Sans({ subsets: ["latin"], variable: "--v-sans" });

export const metadata: Metadata = { title: "Salle des ventes", robots: { index: false, follow: false } };

/** Redesign demo, development only: the member experience staged as an auction house catalogue and saleroom, on the real API. */
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className={`${serif.variable} ${sans.variable}`}>
      <Vente />
    </div>
  );
}
