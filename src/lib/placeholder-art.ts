/**
 * Image de remplacement (SVG) tant que le stockage des vraies photos n'existe pas.
 * Repris du prototype : un paysage + une silhouette, coloré selon le numéro et la rareté.
 */
export function placeholderSvg(i: number, legendary: boolean): string {
  const h = (i * 53 + 20) % 360;
  const pal = legendary
    ? ["#ffd36b", "#ff8a3d", "#6b2fd6"]
    : [`hsl(${h} 75% 72%)`, `hsl(${(h + 40) % 360} 70% 55%)`, `hsl(${(h + 85) % 360} 55% 28%)`];
  const sx = 70 + ((i * 61) % 160), sy = 110 + ((i * 37) % 120), fx = 120 + ((i * 29) % 90);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${pal[0]}"/><stop offset=".6" stop-color="${pal[1]}"/><stop offset="1" stop-color="${pal[2]}"/></linearGradient><radialGradient id="s"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><rect width="300" height="400" fill="url(#g)"/><circle cx="${sx}" cy="${sy}" r="95" fill="url(#s)"/><circle cx="${sx}" cy="${sy}" r="34" fill="#fff" opacity=".85"/><path d="M0 ${300 - (i % 3) * 15} Q 80 ${250 + (i % 4) * 10} 160 290 T 300 ${270 + (i % 5) * 8} V400 H0Z" fill="${pal[2]}" opacity=".55"/><path d="M0 345 Q 100 ${305 + (i % 3) * 12} 200 345 T 300 335 V400 H0Z" fill="#000" opacity=".35"/><g fill="#000" opacity=".55"><circle cx="${fx}" cy="262" r="15"/><path d="M${fx - 22} 400 Q ${fx - 24} 284 ${fx} 280 Q ${fx + 24} 284 ${fx + 22} 400Z"/></g></svg>`;
}
