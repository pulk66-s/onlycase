//! Placeholder images (`src/lib/placeholder-art.ts` and the cover route): abstract SVG art for seeded photos that have
//! no stored file, and for collections without a cover.

/// `placeholderSvg(i, legendary)`: a landscape and a silhouette, colored by number and rarity.
pub fn placeholder_svg(i: i64, legendary: bool) -> String {
    let h = (i * 53 + 20) % 360;
    let pal: [String; 3] = if legendary {
        ["#ffd36b".into(), "#ff8a3d".into(), "#6b2fd6".into()]
    } else {
        [format!("hsl({h} 75% 72%)"), format!("hsl({} 70% 55%)", (h + 40) % 360), format!("hsl({} 55% 28%)", (h + 85) % 360)]
    };
    let (sx, sy, fx) = (70 + (i * 61) % 160, 110 + (i * 37) % 120, 120 + (i * 29) % 90);
    let m = |n: i64| i % n;
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{p0}"/><stop offset=".6" stop-color="{p1}"/><stop offset="1" stop-color="{p2}"/></linearGradient><radialGradient id="s"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><rect width="300" height="400" fill="url(#g)"/><circle cx="{sx}" cy="{sy}" r="95" fill="url(#s)"/><circle cx="{sx}" cy="{sy}" r="34" fill="#fff" opacity=".85"/><path d="M0 {a} Q 80 {b} 160 290 T 300 {c} V400 H0Z" fill="{p2}" opacity=".55"/><path d="M0 345 Q 100 {d} 200 345 T 300 335 V400 H0Z" fill="#000" opacity=".35"/><g fill="#000" opacity=".55"><circle cx="{fx}" cy="262" r="15"/><path d="M{fl} 400 Q {fll} 284 {fx} 280 Q {fr} 284 {frr} 400Z"/></g></svg>"##,
        p0 = pal[0],
        p1 = pal[1],
        p2 = pal[2],
        a = 300 - m(3) * 15,
        b = 250 + m(4) * 10,
        c = 270 + m(5) * 8,
        d = 305 + m(3) * 12,
        fl = fx - 22,
        fll = fx - 24,
        fr = fx + 24,
        frr = fx + 22,
    )
}

/// Hue of a collection's placeholder cover: `[...slug].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7)`.
pub fn cover_hue(slug: &str) -> i64 {
    slug.chars().fold(7i64, |a, c| {
        let mut buf = [0u16; 2];
        let unit = c.encode_utf16(&mut buf)[0];
        (a * 31 + i64::from(unit)) % 360
    })
}

/// The placeholder cover of a collection without (visible) cover image.
pub fn placeholder_cover(slug: &str) -> String {
    let h = cover_hue(slug);
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl({h} 70% 60%)"/><stop offset="1" stop-color="hsl({} 60% 28%)"/></linearGradient></defs><rect width="600" height="400" fill="url(#g)"/><circle cx="440" cy="130" r="70" fill="#fff" opacity=".25"/></svg>"##,
        (h + 70) % 360
    )
}
