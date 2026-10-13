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
