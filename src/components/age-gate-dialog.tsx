"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useT } from "@/i18n/provider";
import { AGE_GATE_EXIT_URL, ageCookie } from "@/lib/age-gate";

/** The gate itself (see age-gate.tsx): server-rendered over the page, which stays in the HTML but cannot be reached until "yes". */
export function AgeGateDialog({ children }: { children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (!open) return;
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = "hidden";
    return () => { html.style.overflow = before; };
  }, [open]);

  const accept = () => {
    document.cookie = ageCookie(location.protocol === "https:");
    setOpen(false);
  };

  return (
    <>
      <div className="age-gate-page" inert={open}>{children}</div>
      {open && (
        <div className="age-gate" role="dialog" aria-modal="true" aria-labelledby="age-gate-title" aria-describedby="age-gate-text">
          <div className="age-gate-box">
            <p className="logo">Only<b>Case</b></p>
            <h2 id="age-gate-title">{t("Adults only")}</h2>
            <p id="age-gate-text">{t("OnlyCase is reserved for adults. Confirm that you are 18 or older to continue.")}</p>
            <div className="age-gate-actions">
              <button type="button" className="btn btn-primary" autoFocus onClick={accept}>{t("I am 18 or older")}</button>
              {/* A plain link: leaving works even before the page is interactive. */}
              <a className="btn btn-outline" href={AGE_GATE_EXIT_URL} rel="noreferrer">{t("I am under 18")}</a>
            </div>
            <small>{t("Your answer is remembered on this device for a year.")}</small>
          </div>
        </div>
      )}
    </>
  );
}
