"use client";

import { useEffect, useState } from "react";
import { api } from "./types";

type Account = { id: string; username: string; email: string; role: string };

/** Development only: floating menu to jump from one local test account to another. Renders nothing in production. */
export function DevSwitcher({ onLogout }: { onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ current: string | null; accounts: Account[] } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/dev/accounts").then((r) => (r.ok ? r.json() : null)).then(setData).catch(() => {});
  }, []);
  if (!data) return null;

  const reload = () => fetch("/api/dev/accounts").then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {});
  async function switchTo(userId: string) {
    setBusy(true);
    try {
      await api("/api/dev/switch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) });
      window.location.reload();
    } catch { setBusy(false); }
  }
  async function create() {
    setBusy(true);
    try {
      await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      window.location.reload();
    } catch { setBusy(false); }
  }

  return (
    <div style={{ position: "relative", display: "flex", gap: 6, marginRight: 14, flex: "none", font: "12px/1.4 system-ui, sans-serif" }}>
      {open && (
        <div style={{ position: "absolute", top: "100%", left: 0, marginTop: 6, zIndex: 1000, maxHeight: 320, overflowY: "auto", minWidth: 220, background: "#1c1c22", color: "#eee", border: "1px solid #444", borderRadius: 8, padding: 6 }}>
          {data.accounts.map((a) => (
            <button key={a.id} disabled={busy || a.id === data.current} onClick={() => switchTo(a.id)}
              style={{ display: "block", width: "100%", textAlign: "left", padding: "4px 8px", background: a.id === data.current ? "#333" : "transparent", color: "inherit", border: 0, borderRadius: 4, cursor: "pointer" }}>
              {a.id === data.current ? "● " : ""}{a.username}{a.role !== "USER" ? ` · ${a.role.toLowerCase()}` : ""}
            </button>
          ))}
          <button disabled={busy} onClick={create} style={{ display: "block", width: "100%", textAlign: "left", padding: "4px 8px", marginTop: 4, borderTop: "1px solid #444", background: "transparent", color: "inherit", border: 0, cursor: "pointer" }}>
            + New test account
          </button>
        </div>
      )}
      <button onClick={() => { setOpen((o) => !o); if (!open) void reload(); }} style={{ padding: "4px 10px", borderRadius: 999, background: "#1c1c22", color: "#eee", border: "1px solid #444", cursor: "pointer" }}>
        🛠 Dev
      </button>
      <button onClick={onLogout} style={{ padding: "4px 10px", borderRadius: 999, background: "#1c1c22", color: "#eee", border: "1px solid #444", cursor: "pointer" }}>
        Logout
      </button>
    </div>
  );
}
