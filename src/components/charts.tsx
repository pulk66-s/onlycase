"use client";

import { useLocale, useT } from "@/i18n/provider";

export type DayPoint = { day: string; value: number };

/**
 * Daily bar chart: one series, one accent colour, thin rounded bars with a 2px gap and a baseline. Hover (or focus) a bar
 * for its value; a table view is available below for screen readers and exact figures.
 */
export function DayBars({ title, data, format }: { title: string; data: DayPoint[]; format: (v: number) => string }) {
  const t = useT();
  const locale = useLocale();
  const max = Math.max(1, ...data.map((d) => d.value));
  const total = data.reduce((a, d) => a + d.value, 0);
  const W = 100, H = 40, gap = 2;
  const bw = (W - gap * (data.length - 1)) / data.length;
  const dateOf = (iso: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(iso));
  return (
    <figure className="daybars">
      <figcaption><b>{title}</b> <span className="muted">{t("total {value}", { value: format(total) })}</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${title}: ${t("total {value}", { value: format(total) })}`}>
        <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} className="base" />
        {data.map((d, i) => {
          const h = d.value === 0 ? 0 : Math.max(1, (d.value / max) * (H - 3));
          return (
            <g key={d.day} tabIndex={0}>
              <title>{`${dateOf(d.day)} · ${format(d.value)}`}</title>
              <rect x={i * (bw + gap)} y={H - 1 - h} width={bw} height={h} rx={Math.min(1.2, bw / 2)} className="bar" />
              <rect x={i * (bw + gap)} y={0} width={bw} height={H} fill="transparent" />
            </g>
          );
        })}
      </svg>
      <div className="axis"><span>{dateOf(data[0].day)}</span><span>{dateOf(data[data.length - 1].day)}</span></div>
      <details>
        <summary>{t("Table view")}</summary>
        <table><tbody>{data.map((d) => <tr key={d.day}><td>{dateOf(d.day)}</td><td>{format(d.value)}</td></tr>)}</tbody></table>
      </details>
    </figure>
  );
}

/** Change against the previous period, with an arrow and a sign so it never relies on colour alone. */
export function Trend({ value }: { value: number | null }) {
  const t = useT();
  if (value === null) return <span className="trend flat">{t("no previous data")}</span>;
  const pct = Math.round(value * 100);
  if (pct === 0) return <span className="trend flat">{t("▬ stable")}</span>;
  return <span className={`trend ${pct > 0 ? "up" : "down"}`}>{pct > 0 ? "▲ +" : "▼ −"}{Math.abs(pct)} %</span>;
}
