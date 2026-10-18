import { ImageResponse } from "next/og";
import { DEFAULT_TIERS } from "@/lib/rarity";

export const OG_SIZE = { width: 1200, height: 630 };

/** Shared preview card (Open Graph / Twitter) in the colours of the sign-in screen: brand, tagline and the five rarities. */
export function ogCard({ tagline, sub, tiers }: { tagline: string; sub: string; tiers: string[] }) {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, color: "#fff", background: "linear-gradient(155deg, #06223a 0%, #0068b3 60%, #00aff0 100%)" }}>
        <div style={{ display: "flex", fontSize: 64, fontWeight: 800, letterSpacing: -2 }}>
          Only<span style={{ color: "#8fe6ff" }}>Case</span>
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

/** Square app icon: the initials of the logo on the brand gradient. iOS rounds the corners of its icons itself. */
export function iconImage(size: number, { rounded = true } = {}) {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: size * 0.62, fontWeight: 900, letterSpacing: -size * 0.02, borderRadius: rounded ? size * 0.22 : 0, background: "linear-gradient(155deg, #06223a 0%, #0068b3 60%, #00aff0 100%)" }}>
        O<span style={{ color: "#8fe6ff" }}>C</span>
      </div>
    ),
    { width: size, height: size },
  );
}
