"use client";

import { useCallback, useEffect, useState } from "react";
import { App } from "./app";
import { AuthScreen, type Notice } from "./auth";

const NOTICES: Record<string, Notice> = {
  "verified=1": { kind: "ok", text: "Adresse e-mail confirmée ✓ Tu peux te connecter." },
  "error=invalid_link": { kind: "error", text: "Ce lien est invalide ou a expiré. Demande-en un nouveau en essayant de te connecter." },
  "error=google_unavailable": { kind: "error", text: "La connexion Google n'est pas configurée." },
  "error=google_denied": { kind: "error", text: "Connexion Google annulée." },
  "error=google_failed": { kind: "error", text: "La connexion Google a échoué. Réessaie." },
  "error=google_consent": { kind: "error", text: "Pour créer un compte avec Google, passe par « Créer un compte » et coche les deux cases." },
};

/** Porte d'entrée : sans session valide (e-mail vérifié), seul l'écran de connexion est accessible. */
export function Root() {
  const [state, setState] = useState<"loading" | "anon" | "user">("loading");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [resetToken, setResetToken] = useState<string | null>(null);

  const check = useCallback(async () => {
    try {
      const res = await fetch("/api/me");
      setState(res.ok ? "user" : "anon");
    } catch { setState("anon"); }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      const q = new URLSearchParams(window.location.search);
      const reset = q.get("reset");
      const key = [...q.entries()].map(([k, v]) => `${k}=${v}`).find((kv) => NOTICES[kv]);
      if (reset) setResetToken(reset);
      if (key) setNotice(NOTICES[key]);
      if (reset || key) window.history.replaceState(null, "", "/");
      void check();
    });
    const onUnauth = () => setState("anon");
    window.addEventListener("oc-unauth", onUnauth);
    return () => window.removeEventListener("oc-unauth", onUnauth);
  }, [check]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setNotice({ kind: "ok", text: "Tu es déconnecté." });
    setState("anon");
  }

  if (state === "loading") return <div className="auth-loading" aria-busy="true" />;
  if (state === "anon") return <AuthScreen notice={notice} resetToken={resetToken} onLoggedIn={() => { setNotice(null); setState("user"); }} onResetDone={() => setResetToken(null)} />;
  return <App onLogout={logout} />;
}
