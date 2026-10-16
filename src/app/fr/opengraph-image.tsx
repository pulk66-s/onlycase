import { OG_SIZE, ogCard } from "@/lib/og-card";

export const alt = "OnlyCase : ouvrez des caisses photo de vos créateurs préférés";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function Image() {
  return ogCard({
    tagline: "Ouvrez une caisse. Collectionnez la photo.",
    sub: "Collections de créateurs · tirages vérifiables · échanges",
    tiers: ["Commune", "Peu commune", "Rare", "Épique", "Légendaire"],
  });
}
