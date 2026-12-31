// Run: node --test test/ (moved from viliha/odin, ODIN-353). The plugin's trust posture (ODIN-189): what a person installing odin/ can rely on, pinned by tests.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { argv, PROGRAMS, startable } from "../odin/scan/check.mjs";
import { check, compute, write } from "../tools/checksums.mjs";

const plugin = fileURLToPath(new URL("../odin", import.meta.url));
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const sources = walk(plugin).filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs")).map((f) => ({ file: relative(plugin, f), text: readFileSync(f, "utf8") }));
/** Code lines only: comment lines and block-comment bodies dropped. */
const code = (t) => t.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

test("no npm dependencies: no package.json under the plugin, and imports are node: builtins or relative files", () => {
  assert.ok(!walk(plugin).some((f) => f.endsWith("package.json")), "the plugin has no package.json");
  for (const { file, text } of sources) {
    for (const m of code(text).matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
      const spec = m[1] ?? m[2] ?? m[3];
      assert.ok(spec.startsWith("node:") || spec.startsWith("."), `${file} imports ${spec}`);
    }
  }
});

test("the only network calls go to the configured ODIN API", () => {
  const banned = /node:(https?|http2|dgram|tls|dns)\b/;
  for (const { file, text } of sources) {
    const c = code(text);
    assert.ok(!banned.test(c), `${file} uses a network module`);
    assert.ok(!/\b(XMLHttpRequest|WebSocket|EventSource)\b/.test(c), `${file} opens another kind of connection`);
    for (const line of c.split("\n").filter((l) => /\bfetch(Impl)?\(/.test(l) && !/function|=\s*fetch\b/.test(l.split("(")[0] + "("))) {
      assert.match(line, /fetch(Impl)?\(\s*`\$\{(api|base)(\.replace\([^)]*\))?\}/, `${file}: a call that does not start at the ODIN API: ${line.trim().slice(0, 90)}`);
    }
    for (const u of c.match(/https?:\/\/[^\s"'`)]+/g) ?? []) assert.equal(new URL(u).hostname, "api.viliha.com", `${file} names ${u}`);
  }
  assert.ok(sources.filter((s) => /\bfetchImpl\(/.test(code(s.text))).length >= 3, "the check saw the real calls");
  // net is the relay's local socket only
  assert.deepEqual(sources.filter((s) => /node:net"/.test(s.text)).map((s) => s.file), ["hooks/relay.mjs"]);
});

test("child processes: only git, node and the keychain reader, never through a shell", () => {
  const allowed = new Set(['"git"', '"security"', "process.execPath"]);
  for (const { file, text } of sources) {
    const c = code(text);
    assert.ok(!/\bshell\s*:\s*true/.test(c), `${file} uses shell:true`);
    assert.ok(!/\b(exec|execSync)\(/.test(c), `${file} uses exec with a shell string`);
    for (const m of c.matchAll(/\b(execFileSync|execFile|spawnSync|spawn)\(\s*([^,)]+)/g)) {
      if (/function|run\s*=/.test(c.slice(Math.max(0, m.index - 20), m.index))) continue;
      // `odin env run -- <program>` starts the program the person named, by its own argument list (R-27); nothing else may
      if (file === "scan/env.mjs" && m[1] === "spawn" && m[2].trim() === "o.child[0]") continue;
      // `/odin:check` starts the project's own build and test tools, each named in PROGRAMS (ODIN-1142)
      if (["scan/check.mjs", "scan/doctor.mjs"].includes(file) && m[1] === "spawn" && m[2].trim() === "args[0]") continue;
      // which compiler a test receipt is made with: its version is asked for, nothing else (ODIN-1141)
      if (file === "scan/state.mjs" && /^"(rustc|python3)", \["-V"\]/.test(c.slice(m.index + m[1].length + 1))) continue;
      assert.ok(allowed.has(m[2].trim()), `${file} runs ${m[2]}`);
    }
  }
});

test("/odin:check and /odin:speed start nothing but known build and test tools", () => {
  assert.deepEqual([...PROGRAMS], ["bun", "cargo", "go", "mypy", "node", "npm", "npx", "pnpm", "pytest", "ruff", "yarn"]);
  for (const file of ["scan/check.mjs", "scan/doctor.mjs"]) {
    const text = code(sources.find((s) => s.file === file).text);
    assert.equal(text.match(/\bspawn\(/g).length, 1, `${file}: one place starts a program`);
    assert.match(text, /const \{ dir, args: named \} = argv\(line\);\s*const args = startable\(named\);/, `${file}: and what it starts went through the list`);
  }
  // On Windows npm's own script is started with the node that runs this; nothing else is ever put in a tool's place.
  for (const tool of PROGRAMS) for (const platform of ["win32", "linux", "darwin"]) assert.ok([tool, process.execPath].includes(startable([tool], { platform })[0]), `${tool} on ${platform}`);
  for (const line of ["sh -c ls", "bash x", "curl x", "/usr/bin/env node"]) assert.throws(() => argv(line), /is not a build or test tool/);
});

test("no eval and no new Function", () => {
  for (const { file, text } of sources) assert.ok(!/\beval\(|\bnew\s+Function\(|\bvm\.run/.test(code(text)), `${file} evaluates strings`);
});

test("CHECKSUMS.txt is current for the plugin as committed", () => {
  assert.deepEqual(check(plugin), { changed: [], missing: [], extra: [] }, "run: node tools/checksums.mjs write");
});

test("checksums notice a changed file, an extra file and a missing one", () => {
  const dir = mkdtempSync(join(tmpdir(), "odin-sums-"));
  try {
    cpSync(plugin, dir, { recursive: true });
    write(dir);
    assert.deepEqual(check(dir), { changed: [], missing: [], extra: [] });
    assert.ok(Object.keys(compute(dir)).includes("hooks/gate.mjs"));
    writeFileSync(join(dir, "hooks/gate.mjs"), `${readFileSync(join(dir, "hooks/gate.mjs"), "utf8")}\n// tampered\n`);
    writeFileSync(join(dir, "hooks/extra.mjs"), "export {};\n");
    rmSync(join(dir, "hooks/watch.mjs"));
    assert.deepEqual(check(dir), { changed: ["hooks/gate.mjs"], missing: ["hooks/watch.mjs"], extra: ["hooks/extra.mjs"] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
