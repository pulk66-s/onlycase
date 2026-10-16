import { OG_SIZE, ogCard } from "@/lib/og-card";

export const alt = "OnlyCase: open photo cases from your favourite creators";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function Image() {
  return ogCard({
    tagline: "Open a case. Collect the photo.",
    sub: "Creators publish their collections · provably fair draws · trading",
    tiers: ["Common", "Uncommon", "Rare", "Epic", "Legendary"],
  });
}
