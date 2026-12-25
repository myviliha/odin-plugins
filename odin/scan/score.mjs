#!/usr/bin/env node
/**
 * Agents with and without the map (ODIN-1046): from graded runs, the links that were right, the links missed, the time and the size of
 * the answer, for each repository and arm. A person grades; this only adds up. Nothing is sent.
 *   node score.mjs <runs.json>
 * runs.json: [{ "task": "…", "repo": "new" | "established", "arm": "with" | "without", "expected": ["file#symbol", …],
 *   "found": ["file#symbol", …], "ms": 0, "tokens": 0 }]
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function score(runs) {
  const groups = new Map();
  for (const r of runs) {
    const key = `${r.repo} ${r.arm}`;
    const g = groups.get(key) ?? groups.set(key, { repo: r.repo, arm: r.arm, runs: 0, expected: 0, found: 0, right: 0, ms: 0, tokens: 0 }).get(key);
    const want = new Set(r.expected);
    const got = new Set(r.found);
    g.runs += 1;
    g.expected += want.size;
    g.found += got.size;
    g.right += [...got].filter((x) => want.has(x)).length;
    g.ms += r.ms;
    g.tokens += r.tokens;
  }
  const share = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  return [...groups.values()].map((g) => ({
    repo: g.repo,
    arm: g.arm,
    runs: g.runs,
    right_percent: share(g.right, g.found),
    missed_percent: share(g.expected - g.right, g.expected),
    average_ms: Math.round(g.ms / g.runs),
    average_tokens: Math.round(g.tokens / g.runs),
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.table(score(JSON.parse(readFileSync(process.argv[2], "utf8"))));
