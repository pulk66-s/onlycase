#!/usr/bin/env bash
# Packages a built tree (after `npm ci` and `npm run build`) into the release tarball that onlycase-deploy installs as is
# (`onlycase-deploy release <sha> <sha256> < release.tar.gz`, docs/DEPLOY_BLUE_GREEN.md « Release construite par le CI »):
# no npm ci and no next build on the server. Run from the repository root:
#   deploy/systemd/make-release.sh <commit sha> <out.tar.gz>
# Writes <out.tar.gz> and <out.tar.gz>.sha256. The archive is the release directory itself:
#   .next/standalone/        the standalone server, with .next/static and public/ copied in (what onlycase@.service runs)
#   node_modules/            only the prisma CLI (+ its schema engine) and dotenv, for `prisma migrate deploy`
#   prisma/, prisma.config.ts the schema and the migrations
#   deploy/                  this folder (smoke-standalone.sh, run by the deploy against the new instance)
#   REVISION                 the commit
#   SYMLINKS                 "<link>\t<target>" of each symlink (relative, inside the release; the server accepts no other)
#   SHA256SUMS               every other regular file's sha256 (the server checks no file is missing or extra)
#   MANIFEST                 KEY=value lines: the commit, the build's Node (version, ABI), arch, libc and glibc, the
#                            prisma engine's target, SHA256SUMS's own sha256 (the server refuses a release it can't run)
set -euo pipefail

SHA=${1:?usage: make-release.sh <commit sha> <out.tar.gz>}
OUT=${2:?usage: make-release.sh <commit sha> <out.tar.gz>}
[[ $SHA =~ ^[0-9a-f]{40}$ ]] || { echo "not a commit sha: $SHA" >&2; exit 2; }
[[ -f .next/standalone/server.js ]] || { echo "no .next/standalone/server.js: run npm run build first" >&2; exit 1; }
OUT=$(realpath -m "$OUT")

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
R=$WORK/release
mkdir -p "$R/.next" "$R/prisma"

# The standalone server laid out as the unit runs it (the copies onlycase-deploy's source mode makes after its build).
cp -a .next/standalone "$R/.next/standalone"
cp -a public "$R/.next/standalone/public"
mkdir -p "$R/.next/standalone/.next"
cp -a .next/static "$R/.next/standalone/.next/static"
# Next copies the build machine's .env files next to server.js, where it would load them: production's values come from
# /srv/onlycase/.env (the unit's EnvironmentFile) and nothing else.
rm -f "$R/.next/standalone"/.env*

cp -a deploy "$R/deploy"
cp -a prisma.config.ts "$R/"
cp -a prisma/schema.prisma prisma/migrations "$R/prisma/"

# sharp: only the build's own native build (MANIFEST: glibc, the build's arch), not the musl ones nor the WebAssembly
# fallback, which glibc never loads (sharp tries @img/sharp-linux-<arch> first; were it unloadable, the CI's and the
# deploy's `require("sharp")` fail loudly instead of falling back to a slower wasm build). Pruned here rather than with
# outputFileTracingExcludes: this script is what fixes the release's platform (MANIFEST, glibc only), while a plain
# standalone build elsewhere (the Dockerfile, a musl machine) keeps what its own platform needs.
IMG="$R/.next/standalone/node_modules/@img"
SHARP_NATIVE="sharp-$(node -p 'process.platform + "-" + process.arch')"
[[ -d $IMG/$SHARP_NATIVE ]] || { echo "no $SHARP_NATIVE in the standalone output: sharp would not load" >&2; exit 1; }
rm -rf "$IMG"/sharp-wasm32 "$IMG"/sharp-linuxmusl-* "$IMG"/sharp-libvips-linuxmusl-*

# `prisma migrate deploy` from the release: the CLI, its schema engine (a native binary, the build's platform, e.g.
# schema-engine-debian-openssl-3.0.x) and what prisma.config.ts imports, with their dependencies as npm installed them,
# minus what migrate deploy never loads (below). A skipped package it does need makes `prisma migrate deploy` fail with
# « Cannot find module » in the CI's « Migrate a scratch database with the release's prisma CLI » step, which runs it
# from the unpacked release with no node_modules above it: never silently on the server.
node - "$R/node_modules" <<'EOF'
const fs = require("fs"), path = require("path");
const dest = process.argv[2], root = path.resolve("node_modules");
const skip = new Set([
  "@prisma/client", "typescript", "better-sqlite3", // the app's client is in .next/standalone; peers prisma.config.ts doesn't use
  // `prisma dev` (a local Postgres in-process, with its HTTP server): the CLI loads @prisma/dev at startup, not these.
  "@electric-sql/pglite", "@electric-sql/pglite-socket", "@electric-sql/pglite-tools",
  "@prisma/query-plan-executor", "@prisma/streams-local", "find-my-way", "foreground-child",
  // Studio's database drivers (migrations go through the schema engine binary).
  "mysql2", "postgres",
]);
// Studio: the CLI loads @prisma/studio-core's server side (data/bff) at startup, none of its dependencies (React, charts,
// graph layout for the browser UI). Skipping them all, rather than naming them, stays right when Studio adds UI ones.
const noDependencies = new Set(["@prisma/studio-core"]);
const seen = new Set();
function resolve(from, name) { // Node's lookup: <dir>/node_modules/<name>, then each parent's, up to the root's.
  for (let dir = from; ; dir = path.dirname(dir)) {
    const p = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(p, "package.json"))) return p;
    if (dir === path.dirname(root) || dir === path.dirname(dir)) return null;
  }
}
function add(dir) {
  if (seen.has(dir)) return;
  seen.add(dir);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  fs.cpSync(dir, path.join(dest, path.relative(root, dir)), {
    recursive: true, dereference: false, filter: (src) => path.basename(src) !== "node_modules" || src === dir,
  });
  if (noDependencies.has(pkg.name)) return;
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
    if (skip.has(name)) continue;
    const p = resolve(dir, name);
    if (p) add(p);
    else if (!(pkg.optionalDependencies && name in pkg.optionalDependencies)) throw new Error(`${pkg.name}: ${name} not installed`);
  }
}
for (const name of ["prisma", "dotenv"]) add(path.join(root, name));
console.log(`node_modules for migrations: ${seen.size} packages`);
EOF
ENGINE=$(cd "$R/node_modules/@prisma/engines" && ls schema-engine-* 2>/dev/null | head -n 1)
[[ -n $ENGINE ]] || { echo "no schema engine in node_modules/@prisma/engines" >&2; exit 1; }

echo "$SHA" >"$R/REVISION"
# The standalone output links a few packages (.next/standalone/.next/node_modules/<pkg>-<hash> -> ../../node_modules/<pkg>):
# relative symlinks inside the release, the only ones the server accepts, each listed in SYMLINKS. No other file type.
RROOT=$(realpath -e "$R")
while IFS= read -r -d '' link; do
  target=$(readlink "$link")
  [[ $target != /* && $(realpath -e "$link") == "$RROOT"/* ]] || { echo "symlink out of the release: $link -> $target" >&2; exit 1; }
done < <(find "$R" -type l -print0)
[[ -z $(find "$R" ! -type f ! -type d ! -type l -print -quit) ]] || { echo "the release holds a special file" >&2; exit 1; }
(cd "$R" && find . -type l -printf '%p\t%l\n' | LC_ALL=C sort) >"$R/SYMLINKS"
(cd "$R" && find . -type f ! -path ./SHA256SUMS ! -path ./MANIFEST -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) >"$R/SHA256SUMS"

{
  echo "FORMAT=1"
  echo "SHA=$SHA"
  echo "BUILT_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  node -e 'console.log(`NODE_VERSION=${process.version}\nNODE_ABI=${process.versions.modules}\nPLATFORM=${process.platform}\nARCH=${process.arch}`)'
  # glibc only (sharp's @img/*-linux-x64 and the schema engine are glibc builds); a newer one on the server is fine.
  echo "LIBC=glibc"
  echo "GLIBC=$(getconf GNU_LIBC_VERSION | awk '{print $2}')"
  echo "PRISMA_SCHEMA_ENGINE=$ENGINE"
  echo "SHA256SUMS=$(sha256sum "$R/SHA256SUMS" | cut -d' ' -f1)"
} >"$R/MANIFEST"
cat "$R/MANIFEST"

# Guards on the staged tree, which is exactly what the archive unpacks to (the CI's « Package the release » step: CI
# logic lives in repo scripts, not in the workflow). What is pruned above must not come back, and the release must stay
# within its budget: 259 MB unpacked on 2026-12-02 (Next 16.4.6, Prisma 7.10.1), +10 %. A dependency upgrade that grows
# it past the budget fails here: see what grew (du -sh in the staged tree) before raising RELEASE_BUDGET.
RELEASE_BUDGET=285000000
back=()
for p in .next/standalone/node_modules/@img/sharp-wasm32 .next/standalone/node_modules/@img/sharp-linuxmusl-* \
         .next/standalone/node_modules/@img/sharp-libvips-linuxmusl-* node_modules/@electric-sql node_modules/@visx \
         node_modules/elkjs node_modules/@prisma/query-plan-executor node_modules/@prisma/streams-local \
         node_modules/mysql2 node_modules/postgres; do
  [[ -e $R/$p ]] && back+=("$p")
done
if ((${#back[@]})); then
  echo "::error::pruned from the release but back in it: ${back[*]} (sharp's musl/wasm builds, the migrations tree's skip list: see make-release.sh)" >&2
  exit 1
fi
size=$(du -sb "$R" | cut -f1)
echo "release: $size bytes unpacked (budget $RELEASE_BUDGET)"
if ((size > RELEASE_BUDGET)); then
  echo "::error::the release is $size bytes unpacked, over its budget of $RELEASE_BUDGET (make-release.sh): see what grew with du -sh in the release" >&2
  exit 1
fi

tar -C "$R" -czf "$OUT" .
sha256sum "$OUT" | cut -d' ' -f1 >"$OUT.sha256"
echo "$OUT: $(du -h "$OUT" | cut -f1), sha256 $(cat "$OUT.sha256"), $(wc -l <"$R/SHA256SUMS") files"

# CI only, a no-op anywhere else (production included): a throwaway TWO_FACTOR_KEY for this job's e2e, written to
# $GITHUB_ENV after the tarball so it can't be in it (deploy/ci/e2e-keys.sh).
"$(dirname "${BASH_SOURCE[0]}")/../ci/e2e-keys.sh"
