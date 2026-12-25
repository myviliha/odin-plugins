#!/usr/bin/env node
/**
 * What the code reader finds in one repository and how long it takes (ODIN-1038): symbols by kind, links by how sure they are, unknown
 * calls, and the size of what would be sent. Nothing is sent and nothing is written.
 *   node measure.mjs <repository folder>
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { scanRepo, toDeltas } from "./build.mjs";

export function measure(repo) {
  const t0 = performance.now();
  const stats = {};
  const scan = scanRepo(resolve(repo), undefined, { stats });
  const ms = Math.round(performance.now() - t0);
  const kinds = {};
  for (const i of scan.items) for (const s of i.symbols ?? []) kinds[s.kind] = (kinds[s.kind] ?? 0) + 1;
  const sent = toDeltas({ parts: scan.parts, items: scan.items });
  return {
    files: scan.items.length,
    files_read_for_symbols: scan.items.filter((i) => i.symbols).length,
    symbols: kinds,
    ...stats,
    scan_ms: ms,
    requests: sent.length,
    bytes: sent.reduce((n, d) => n + Buffer.byteLength(JSON.stringify(d)), 0),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(measure(process.argv[2] ?? "."), null, 2));
