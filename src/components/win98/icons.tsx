/** Pixel icons of OnlyCase 98, drawn on a 16×16 grid: one character per pixel, "." is transparent. */

const PALETTE: Record<string, string> = {
  k: "#000000", w: "#ffffff", g: "#c0c0c0", d: "#808080",
  Y: "#ffff00", F: "#f5d76e", f: "#fff3b0", h: "#b8901c",
  B: "#0000ff", S: "#6aa8ff", G: "#008000", L: "#22b14c", c: "#008080",
  r: "#c41e1e", o: "#c88a40", O: "#e8bf7a", R: "#7a4a12", T: "#f0d890",
};

const MAPS = {
  folder: [
    "", "", ".kkkkk", "kfFFFFk", "kFfffffkkkkkkkk.", "kfFFFFFFFFFFFFFk",
    "kfFFFFFFFFFFFFhk", "kfFFFFFFFFFFFFhk", "kfFFFFFFFFFFFFhk", "kfFFFFFFFFFFFFhk", "kfFFFFFFFFFFFFhk",
    "kfFFFFFFFFFFFFhk", "kfFFFFFFFFFFFFhk", "khhhhhhhhhhhhhhk", "kkkkkkkkkkkkkkkk",
  ],
  computer: [
    "", ".kkkkkkkkkkkkkk.", ".kggggggggggggdk", ".kgkkkkkkkkkkgdk", ".kgkcccccccckgdk", ".kgkcwcccccckgdk",
    ".kgkcccccccckgdk", ".kgkcccccccckgdk", ".kgkkkkkkkkkkgdk", ".kggggggggggLgdk", ".kdddddddddddddk",
    ".kkkkkkkkkkkkkkk", ".....kggggk", "...kkggggggkk", "..kggggggggggdk", "..kkkkkkkkkkkkk",
  ],
  trash: [
    "", "....kkkkkkkk", "...kwggggggdk", "..kkkkkkkkkkkkk", "..kwgdgdgdgdgdk", "...kgdgdgdgdgk",
    "...kdgdgdgdgdk", "...kgdgdgdgdgk", "...kdgdgdgdgdk", "...kgdgdgdgdgk", "...kdgdgdgdgdk",
    "...kgdgdgdgdgk", "...kdgdgdgdgdk", "....kgdgdgdgk", "....kkkkkkkkk",
  ],
  trashFull: [
    "....ww.wwww", "...kwwwwwwwwk", "...kwwSwwwwdk", "..kkkkkkkkkkkkk", "..kwgdgdgdgdgdk", "...kgdgdgdgdgk",
    "...kdgdgdgdgdk", "...kgdgdgdgdgk", "...kdgdgdgdgdk", "...kgdgdgdgdgk", "...kdgdgdgdgdk",
    "...kgdgdgdgdgk", "...kdgdgdgdgdk", "....kgdgdgdgk", "....kkkkkkkkk",
  ],
  notes: [
    "", "..k.k.k.k.k.k", ".kkkkkkkkkkkkk", ".kwwwwwwwwwwwdk", ".kwBBBBBBBBBwdk", ".kwwwwwwwwwwwdk",
    ".kwBBBBBBwwwwdk", ".kwwwwwwwwwwwdk", ".kwBBBBBBBBwwdk", ".kwwwwwwwwwwwdk", ".kwBBBBBwwwwwdk",
    ".kwwwwwwwwwwwdk", ".kwwwwwwwwwwwdk", ".kddddddddddddk", ".kkkkkkkkkkkkkk",
  ],
  box: [
    "", "", "....kkkkkkkk", "...kOOOOOOOOk", "..kOOOOTTOOOOk", ".kkkkkkTTkkkkkk.",
    ".koooooTToooooRk", ".koooooTToooooRk", ".koooooTToooooRk", ".koooooooooooRk", ".kooookkkkooooRk",
    ".kooookwwkooooRk", ".kooookkkkooooRk", ".kRRRRRRRRRRRRRk", ".kkkkkkkkkkkkkkk",
  ],
  image: [
    ".kkkkkkkkkk", ".kwwwwwwwwkk", ".kwwwwwwwwkwk", ".kwwwwwwwwkkkk", ".kwwwwwwwwwwwk", ".kwSSSSSSSSSwk",
    ".kwSSSSYSSSSwk", ".kwSSSSSSSSSwk", ".kwSSSLSSSSSwk", ".kwSSLLLSSLSwk", ".kwSLLLLLLLLwk",
    ".kwGGGGGGGGGwk", ".kwwwwwwwwwwwk", ".kkkkkkkkkkkkk",
  ],
  missing: [
    ".dddddddddd", ".dgggggggggdd", ".dgggggggggdgd", ".dggggggggddddd", ".dgggggggggggd", ".dgggggggggggd",
    ".dgggrrgrrgggd", ".dggggrrrggggd", ".dgggggrggggggd", ".dggggrrrggggd", ".dgggrrgrrgggd",
    ".dgggggggggggd", ".dgggggggggggd", ".ddddddddddddd",
  ],
  doc: [
    ".kkkkkkkkk", ".kwwwwwwwkk", ".kwwwwwwwkwk", ".kwddddwwkkkk", ".kwwwwwwwwwwk", ".kwddddddddwk",
    ".kwwwwwwwwwwk", ".kwddddddwwwk", ".kwwwwwwwwwwk", ".kwddddddddwk", ".kwwwwwwwwwwk",
    ".kwdddddwwwwk", ".kwwwwwwwwwwk", ".kkkkkkkkkkkk",
  ],
  info: [
    ".....kkkkkk", "...kkBBBBBBkk", "..kBBBBwwBBBBk", ".kBBBBBwwBBBBBk", ".kBBBBBBBBBBBBk", "kBBBBBwwwBBBBBBk",
    "kBBBBBBwwBBBBBBk", "kBBBBBBwwBBBBBBk", "kBBBBBBwwBBBBBBk", "kBBBBBBwwBBBBBBk", ".kBBBBBwwBBBBBk",
    ".kBBBBwwwwBBBBk", "..kBBBBBBBBBBk", "...kkBBBBBBkk", ".....kkkkkk",
  ],
  warn: [
    ".......kk", "......kYYk", "......kYYk", ".....kYYYYk", ".....kYkkYk", "....kYYkkYYk",
    "....kYYkkYYk", "...kYYYkkYYYk", "...kYYYkkYYYk", "..kYYYYYYYYYYk", "..kYYYYkkYYYYk",
    ".kYYYYYkkYYYYYk", ".kYYYYYYYYYYYYk", "kkkkkkkkkkkkkkkk",
  ],
  star: [
    ".......kk", "......kYYk", "......kYYk", ".....kYYYYk", "kkkkkkYYYYkkkkkk", ".kYYYYYYYYYYYYk",
    "..kYYYYYYYYYYk", "...kYYYYYYYYk", "....kYYYYYYk", "....kYYYYYYk", "...kYYYkkYYYk",
    "...kYYk..kYYk", "..kYk......kYk", "..kk........kk",
  ],
  key: [
    "", "...kkkk", "..kYYYYk", ".kYYkkYYk", ".kYk..kYk", ".kYk..kYk",
    ".kYYkkYYk", "..kYYYYYkkkkkkk", "...kkkkYYYYYYYYk", "......kkkkkYkYk", "..........k.k",
  ],
  logo: [
    "", "", "....kkkk", "...kddddk", ".kkkkkkkkkkkkkk", ".krrrrkkkkrrrrk",
    ".krrrkwwwwkrrrk", ".krrkwBBBBwkrrk", ".krrkwBwBBwkrrk", ".krrkwBBBBwkrrk", ".krrrkwwwwkrrrk",
    ".krrrrkkkkrrrrk", ".kkkkkkkkkkkkkk",
  ],
} satisfies Record<string, string[]>;

export type IconName = keyof typeof MAPS;

/** One pixel icon; each row is drawn as runs of same-coloured pixels. */
export function Icon({ name, size = 32, className = "" }: { name: IconName; size?: number; className?: string }) {
  const rects: React.ReactNode[] = [];
  MAPS[name].forEach((row, y) => {
    let x = 0;
    while (x < 16) {
      const ch = row[x] ?? ".";
      let end = x + 1;
      while (end < 16 && (row[end] ?? ".") === ch) end++;
      if (ch !== "." && PALETTE[ch]) rects.push(<rect key={`${y}-${x}`} x={x} y={y} width={end - x} height={1} fill={PALETTE[ch]} />);
      x = end;
    }
  });
  return (
    <svg className={`w98-icon ${className}`} viewBox="0 0 16 16" width={size} height={size} shapeRendering="crispEdges" aria-hidden="true">
      {rects}
    </svg>
  );
}
