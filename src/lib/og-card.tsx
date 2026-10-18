import { ImageResponse } from "next/og";
import { DEFAULT_TIERS } from "@/lib/rarity";

/** Crate pictogram of the wordmark (same drawing as the --crate mask in globals.css). */
function Crate({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24">
      <path fillRule="evenodd" fill={color} d="M3 3.5h18a1 1 0 0 1 1 1V8H2V4.5a1 1 0 0 1 1-1zM3 9.5h18V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM10 11v4h4v-4z" />
    </svg>
  );
}

export const OG_SIZE = { width: 1200, height: 630 };

/** Shared preview card (Open Graph / Twitter) in the colours of the sign-in screen: brand, tagline and the five rarities. */
export function ogCard({ tagline, sub, tiers }: { tagline: string; sub: string; tiers: string[] }) {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, color: "#fff", background: "linear-gradient(155deg, #110e33 0%, #3127a8 60%, #4f46e5 100%)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 64, fontWeight: 800, letterSpacing: -2 }}>
          <Crate size={66} color="#c7c4ff" />
          onlycase
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ fontSize: 72, fontWeight: 900, lineHeight: 1.05, letterSpacing: -2.5, maxWidth: 1000 }}>{tagline}</div>
          <div style={{ fontSize: 32, opacity: 0.85, maxWidth: 980 }}>{sub}</div>
        </div>
        <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
          {DEFAULT_TIERS.map((tier, i) => (
            <div key={tier.key} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 24, fontWeight: 700, padding: "10px 18px", borderRadius: 999, background: "rgba(255,255,255,.12)", border: `2px solid ${tier.color}` }}>
              <div style={{ width: 14, height: 14, borderRadius: 999, background: tier.color }} />
              {tiers[i]}
            </div>
          ))}
          <div style={{ marginLeft: "auto", fontSize: 24, fontWeight: 800, padding: "8px 14px", borderRadius: 10, background: "#1b2631" }}>18+</div>
        </div>
      </div>
    ),
    OG_SIZE,
  );
}

/** Square app icon: the crate pictogram of the logo on the brand gradient. iOS rounds the corners of its icons itself. */
export function iconImage(size: number, { rounded = true } = {}) {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: rounded ? size * 0.22 : 0, background: "linear-gradient(155deg, #110e33 0%, #3127a8 60%, #4f46e5 100%)" }}>
        <Crate size={size * 0.6} color="#fff" />
      </div>
    ),
    { width: size, height: size },
  );
}
