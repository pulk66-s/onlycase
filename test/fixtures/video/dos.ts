/**
 * Hostile inputs from the security review of the video stripper, built on the fly (several are ~50 MB). Each one used
 * to freeze or crash the server: counts that cost no bytes, quadratic range checks, millions of tiny boxes/elements.
 * Mirrored by `dos_inputs()` in rust/crates/catalog/tests/video_metadata.rs.
 */
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const box = (t: string, ...parts: Buffer[]) => {
  const d = Buffer.concat(parts);
  return Buffer.concat([u32(d.length + 8), Buffer.from(t, "latin1"), d]);
};
const full = (t: string, ...p: Buffer[]) => box(t, u32(0), ...p);
const z = (n: number) => Buffer.alloc(n);
const ftyp = box("ftyp", Buffer.from("isom"), u32(0), Buffer.from("isom"));
const mvhd = full("mvhd", z(96));
const tkhd = (id: number) => {
  const d = z(80);
  d.writeUInt32BE(id, 8);
  return full("tkhd", d);
};
const mdhd = () => {
  const d = z(20);
  d.writeUInt32BE(1000, 8);
  return full("mdhd", d);
};
const hdlr = full("hdlr", u32(0), Buffer.from("vide"), z(12));
const trak = (id: number, stbl: Buffer) => box("trak", tkhd(id), box("mdia", mdhd(), hdlr, box("minf", stbl)));

/** Fixed sample size, 2^32-1 samples in one chunk: no table bytes behind the count (16 tracks). */
function stszFixed() {
  const stbl = () => box("stbl", full("stsz", u32(1), u32(0xffffffff)), full("stsc", u32(1), u32(1), u32(0xffffffff), u32(1)), full("stco", u32(1), u32(0)));
  return Buffer.concat([ftyp, box("moov", mvhd, ...Array.from({ length: 16 }, (_, i) => trak(i + 1, stbl()))), box("mdat", z(16))]);
}

/** Track runs of 2^32-1 samples with no per-sample field (8 of them). */
function trunCount() {
  const stbl = box("stbl", full("stsz", u32(0), u32(0)), full("stsc", u32(0)), full("stco", u32(0)));
  const trun = full("trun", u32(0xffffffff));
  const tfhd = Buffer.concat([u32(20), Buffer.from("tfhd"), u32(0x10), u32(1), u32(0)]);
  const moof = box("moof", full("mfhd", u32(1)), box("traf", tfhd, ...Array(8).fill(trun)));
  return Buffer.concat([ftyp, box("moov", mvhd, trak(1, stbl), box("mvex", full("trex", u32(1), z(16)))), moof, box("mdat", z(16))]);
}

/** `n` one-byte chunks, each in its own mdat: quadratic if ranges are checked against every mdat. */
function quad(n: number) {
  const stco = Buffer.alloc(8 + 4 * n);
  stco.writeUInt32BE(n, 4);
  const stbl = () => box("stbl", full("stsz", u32(1), u32(n)), full("stsc", u32(1), u32(1), u32(1), u32(1)), box("stco", stco));
  let off = ftyp.length + box("moov", mvhd, trak(1, stbl())).length;
  for (let i = 0; i < n; i++, off += 9) stco.writeUInt32BE(off + 8, 8 + 4 * i);
  const mdats = Buffer.alloc(9 * n);
  for (let i = 0; i < n; i++) {
    mdats.writeUInt32BE(9, 9 * i);
    mdats.write("mdat", 9 * i + 4);
  }
  return Buffer.concat([ftyp, box("moov", mvhd, trak(1, stbl())), mdats]);
}

/** `n` one-byte samples, every other byte of one mdat, listed backwards (nothing merges, the sort runs). */
function scattered(n: number) {
  const stco = Buffer.alloc(8 + 4 * n);
  stco.writeUInt32BE(n, 4);
  const stbl = () => box("stbl", full("stsz", u32(1), u32(n)), full("stsc", u32(1), u32(1), u32(1), u32(1)), box("stco", stco));
  const data = ftyp.length + box("moov", mvhd, trak(1, stbl())).length + 8;
  for (let i = 0; i < n; i++) stco.writeUInt32BE(data + 2 * (n - 1 - i), 8 + 4 * i);
  return Buffer.concat([ftyp, box("moov", mvhd, trak(1, stbl())), box("mdat", z(2 * n))]);
}

/** 6.5 million 8-byte `free` boxes at the top level (52 MB). */
function tinyBoxes() {
  const n = 6_500_000;
  const f = Buffer.alloc(8 * n);
  for (let i = 0; i < n; i++) {
    f.writeUInt32BE(8, 8 * i);
    f.write("free", 8 * i + 4);
  }
  return Buffer.concat([ftyp, f]);
}

/** A 50 MB 4-bit stz2 (100 million sample sizes). */
function stz2() {
  const bytes = 50_000_000;
  const stbl = box("stbl", full("stz2", Buffer.from([0, 0, 0, 4]), u32(bytes * 2), z(bytes)), full("stsc", u32(0)), full("stco", u32(0)));
  return Buffer.concat([ftyp, box("moov", mvhd, trak(1, stbl)), box("mdat", z(16))]);
}

const sz8 = (len: number) => {
  const b = Buffer.alloc(8);
  b.writeUIntBE(len, 2, 6);
  b[0] = 1;
  return b;
};
const el = (id: number[], d: Buffer) => Buffer.concat([Buffer.from(id), sz8(d.length), d]);
const ebml = el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x82], Buffer.from("webm")));
const tracks = el([0x16, 0x54, 0xae, 0x6b], el([0xae], Buffer.concat([el([0xd7], Buffer.from([1])), el([0x83], Buffer.from([1]))])));
const voids = (n: number) => {
  const v = Buffer.alloc(2 * n);
  for (let i = 0; i < n; i++) {
    v[2 * i] = 0xec;
    v[2 * i + 1] = 0x80;
  }
  return v;
};

/** 26 million 2-byte Voids in one cluster (52 MB). */
function mkvOneCluster() {
  return Buffer.concat([ebml, el([0x18, 0x53, 0x80, 0x67], Buffer.concat([tracks, el([0x1f, 0x43, 0xb6, 0x75], voids(26_000_000))]))]);
}

/** 250 clusters of 100,000 Voids each (25 million elements spread out, 50 MB). */
function mkvManyClusters() {
  const cluster = el([0x1f, 0x43, 0xb6, 0x75], voids(100_000));
  return Buffer.concat([ebml, el([0x18, 0x53, 0x80, 0x67], Buffer.concat([tracks, ...Array(250).fill(cluster)]))]);
}

export function dosInputs(): { name: string; make: () => Buffer }[] {
  return [
    { name: "stsz fixed size, 2^32 samples x16 tracks", make: stszFixed },
    { name: "trun of 2^32 samples x8", make: trunCount },
    { name: "160k chunks in 160k mdats", make: () => quad(160_000) },
    { name: "1.5M scattered samples listed backwards", make: () => scattered(1_500_000) },
    { name: "6.5M tiny top-level boxes", make: tinyBoxes },
    { name: "50 MB 4-bit stz2", make: stz2 },
    { name: "many elements: 26M Voids in one cluster", make: mkvOneCluster },
    { name: "25M Voids over 250 clusters", make: mkvManyClusters },
  ];
}
