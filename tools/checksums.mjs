#!/usr/bin/env node
/**
 * CHECKSUMS.txt for the plugin (ODIN-189): the sha256 of every file under odin, so a person can see that what they
 * installed is what was released.
 *   node tools/checksums.mjs write   regenerate odin/CHECKSUMS.txt
 *   node tools/checksums.mjs check   exit 1 and list the files that changed, are missing, or are extra
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const NAME = "CHECKSUMS.txt";
const defaultDir = fileURLToPath(new URL("../odin", import.meta.url));

function walk(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), base) : [relative(base, join(dir, e.name)).split("\\").join("/")]));
}

/** { path: sha256 } for every file under dir, except the checksum file itself. */
export function compute(dir = defaultDir) {
  const out = {};
  for (const p of walk(dir).filter((p) => p !== NAME).sort()) out[p] = createHash("sha256").update(readFileSync(join(dir, p))).digest("hex");
  return out;
}

export const render = (sums) => Object.entries(sums).map(([p, h]) => `${h}  ${p}`).join("\n") + "\n";

export function write(dir = defaultDir) {
  writeFileSync(join(dir, NAME), render(compute(dir)));
}

/** Differences between CHECKSUMS.txt and the folder: { changed, missing, extra }. */
export function check(dir = defaultDir) {
  const file = join(dir, NAME);
  const recorded = {};
  if (existsSync(file)) for (const l of readFileSync(file, "utf8").split("\n").filter(Boolean)) recorded[l.slice(66)] = l.slice(0, 64);
  const now = compute(dir);
  return {
    changed: Object.keys(recorded).filter((p) => p in now && now[p] !== recorded[p]),
    missing: Object.keys(recorded).filter((p) => !(p in now)),
    extra: Object.keys(now).filter((p) => !(p in recorded)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  if (cmd === "write") write();
  else if (cmd === "check") {
    const d = check();
    const bad = d.changed.length + d.missing.length + d.extra.length;
    for (const [k, v] of Object.entries(d)) for (const p of v) console.error(`${k}: ${p}`);
    process.exit(bad ? 1 : 0);
  } else {
    console.error("usage: checksums.mjs write|check");
    process.exit(2);
  }
}
