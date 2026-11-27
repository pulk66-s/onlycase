/**
 * Design versions compared side by side, in production too (switch rendered by layout.tsx, labelled as in development).
 * V1 is the current design (globals.css), always the default; each other version is a layer in ui-versions.css scoped to `data-ui`
 * on <html>. The choice is kept in localStorage like the colour theme. The switch is shown to moderators only (ui-switcher-gate.tsx).
 */
export type UiVersion = { id: string; name: string; note: string };

export const UI_VERSIONS: UiVersion[] = [
  { id: "v1", name: "V1 · Actuelle", note: "The design in production (default)" },
  { id: "v2", name: "V2 · Plateforme", note: "Creator platform: system font, fixed brand blue, feed layout" },
];

export const UI_KEY = "oc-ui";

export function readUiVersion() {
  try {
    const v = localStorage.getItem(UI_KEY);
    return UI_VERSIONS.some((u) => u.id === v) ? v! : "v1";
  } catch { return "v1"; }
}

export function saveUiVersion(id: string) {
  try { localStorage.setItem(UI_KEY, id); } catch { /* private mode: applied for this page only */ }
  document.documentElement.dataset.ui = id;
}

/** Back to V1 (the default) for a visitor who may not use the switch, if they had picked another version before. */
export function resetUiVersion() {
  try { if (localStorage.getItem(UI_KEY) === null) return; localStorage.removeItem(UI_KEY); } catch { /* nothing stored */ }
  delete document.documentElement.dataset.ui;
}

/** Inline script run in <head> before the first paint, so a page never flashes in the base version. */
export const uiBootScript = () =>
  `try{var v=localStorage.getItem(${JSON.stringify(UI_KEY)});if(${JSON.stringify(UI_VERSIONS.map((u) => u.id))}.indexOf(v)>0)document.documentElement.dataset.ui=v}catch(e){}`;
