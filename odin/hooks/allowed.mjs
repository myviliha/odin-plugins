/**
 * The gate's session cache (ODIN-518, Albert's benchmark round 2: the gate arm cost 0.42 dollars per success against 0.28 with the
 * MCP only, and bug fixes took 2 to 4 times longer, mostly in a network call before every tool call). A plain "allow" from the server
 * (no reason, no notice) for the same edit target, or the same command, is reused for ALLOW_SECONDS within the same session instead of
 * asking again. Reads never ask (gate.mjs LOCAL_READS, ODIN-521). Never cached: a push or a commit (their files decide the kind of
 * work), a deny or an ask, an allow that carried a reason or a notice, and any call while the company's agents are stopped (the latch
 * file says so). An action that failed is forgotten, so ODIN sees each new try of it (ODIN-747). The window is short so a stop by an administrator still takes hold within it. One small file per session in the
 * temporary folder, holding hashes and times only, never a command or a path in clear. Standard library only.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ALLOW_SECONDS = 120;
const MAX_ENTRIES = 500;
const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

const digest = (text) => createHash("sha256").update(text).digest("hex");

/** What makes two calls the same whatever their scope: an edit's tool and file, or any other tool's name and whole input. */
function actionOf(tool, { "odin-scope": _, ...input }) {
  return digest(`${tool}\n${JSON.stringify(EDITS.has(tool) ? { file: input.file_path ?? input.notebook_path ?? "" } : input)}`);
}

/** The cache's key for a call: the action, then the scope it was allowed in. */
export function keyOf(tool, input = {}) {
  return `${actionOf(tool, input)}.${digest(String(input["odin-scope"] ?? ""))}`;
}

const fileOf = (session) => join(tmpdir(), "odin-gate", `${createHash("sha256").update(String(session)).digest("hex").slice(0, 32)}.json`);

/**
 * The cache of one session: `seen(tool, input)` says whether a plain allow for it is still fresh; `keep(tool, input)` notes one;
 * `drop(tool, input)` forgets it in every scope.
 */
export function sessionCache(session, { now = () => Date.now(), file = session ? fileOf(session) : null } = {}) {
  const load = () => {
    if (!file) return {};
    try {
      const v = JSON.parse(readFileSync(file, "utf8"));
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  };
  return {
    seen(tool, input) {
      const at = load()[keyOf(tool, input)];
      return typeof at === "number" && now() - at < ALLOW_SECONDS * 1000;
    },
    keep(tool, input) {
      if (!file) return;
      const fresh = Object.entries(load()).filter(([, at]) => typeof at === "number" && now() - at < ALLOW_SECONDS * 1000);
      fresh.sort((a, b) => b[1] - a[1]);
      const next = Object.fromEntries([[keyOf(tool, input), now()], ...fresh.slice(0, MAX_ENTRIES - 1)]);
      try {
        mkdirSync(join(tmpdir(), "odin-gate"), { recursive: true, mode: 0o700 });
        writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
      } catch {}
    },
    drop(tool, input) {
      const [all, action] = [Object.entries(load()), actionOf(tool, input ?? {})];
      const left = all.filter(([key]) => !key.startsWith(`${action}.`));
      if (left.length === all.length) return;
      try {
        writeFileSync(file, JSON.stringify(Object.fromEntries(left)), { mode: 0o600 });
      } catch {}
    },
  };
}
