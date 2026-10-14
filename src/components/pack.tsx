"use client";

import { useT } from "@/i18n/provider";

export const Emblem = () => (
  <svg viewBox="0 0 24 24"><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="M3 8l9 5 9-5M12 13v8" /></svg>
);

export function Pack({ title, cracks, still, sub }: { title: string; cracks?: boolean; still?: boolean; sub?: string }) {
  const t = useT();
  return (
    <div className={`pack${still ? " still" : ""}`}>
      <div className="pack-shine" />
      <div className="pack-top">ONLYCASE</div>
      <div className="pack-emblem"><Emblem /></div>
      <div className="pack-name">{title.toUpperCase()}</div>
      <div className="pack-sub">{sub ?? t("SERIES 01")}</div>
      <svg className={`cracks${cracks ? " on" : ""}`} viewBox="0 0 220 308" preserveAspectRatio="none">
        <path pathLength="1" d="M110 154 L96 120 L104 92 L88 52 L94 20" />
        <path pathLength="1" d="M110 154 L132 128 L126 98 L150 70 L160 30" />
        <path pathLength="1" d="M110 154 L80 160 L58 146 L30 160 L6 150" />
        <path pathLength="1" d="M110 154 L140 166 L168 156 L196 172 L214 166" />
        <path pathLength="1" d="M110 154 L100 188 L114 214 L98 250 L106 300" />
        <path pathLength="1" d="M110 154 L124 190 L150 206 L160 248 L186 290" />
      </svg>
    </div>
  );
}

/** The ×10 container: a case with a hinged lid. `open` swings the lid up and lets the light out. */
export function Crate({ title, open, unlocking, colors = [] }: { title: string; open?: boolean; unlocking?: boolean; colors?: string[] }) {
  return (
    <div className={`crate${open ? " open" : ""}${unlocking ? " unlocking" : ""}`}>
      <div className="crate-ray" />
      <div className="crate-light" />
      <div className="crate-cards">
        {colors.map((c, i) => (
          <i key={i} style={{ "--rc": c, "--i": i, "--dx": `${(i - (colors.length - 1) / 2) * 17}px`, "--rot": `${(i - (colors.length - 1) / 2) * 7}deg` } as React.CSSProperties}><Emblem /></i>
        ))}
      </div>
      <div className="crate-body">
        <div className="crate-band l" /><div className="crate-band r" />
        <div className="crate-plate">
          <div className="crate-emblem"><Emblem /></div>
          <div className="crate-name">{title.toUpperCase()}</div>
          <div className="crate-sub">×10</div>
        </div>
        <div className="crate-rivets"><i /><i /><i /><i /></div>
      </div>
      <div className="crate-lid">
        <div className="crate-lid-front"><span className="crate-lock" /></div>
      </div>
    </div>
  );
}
