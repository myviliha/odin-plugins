#!/usr/bin/env node
/**
 * The fixed tasks of the comparison of agents with and without the map (ODIN-1046), and their scoring input. Nothing is sent.
 *
 *   node tools/compare.mjs tasks rust <repository> <index.scip> <new|established> <out-folder> [skip-file ...]
 *   node tools/compare.mjs tasks ts <repository> <folder of the typescript package> <new|established> <out-folder> [skip-file ...]
 *     writes <out-folder>/<repo>.tasks.json (given to the agent) and <repo>.expected.json (never shown to it). The expected callers
 *     are the compiler's (rust-analyzer's index, or the TypeScript compiler), not the map's, so the map is not graded against itself.
 *     The reader only names the definition a reference stands in. A function with a caller in a skip-file is not chosen.
 *   node tools/compare.mjs runs <expected.json ...> -- <answers.json> > runs.json ; node odin/scan/score.mjs runs.json
 *     answers.json: [{ "id": "…", "arm": "with" | "without", "found": ["file#name", …], "ms": 0, "tokens": 0 }]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, relative, resolve } from "node:path";
import { classify, listFiles, readFact } from "../odin/scan/files.mjs";
import { langOf, read } from "../odin/scan/symbols.mjs";
import { fields, packed } from "./grade-links.mjs";

const PER_REPOSITORY = 10;

/** Every definition of a repository and, for each, where the compiler finds it referred to: [{ path, line, refs: [{ path, line }] }]. */
function rustReferences(repo, index) {
  const defs = new Map();
  const refs = new Map();
  for (const [field, doc] of fields(readFileSync(index))) {
    if (field !== 2) continue;
    let path = "";
    const occurrences = [];
    for (const [f, v] of fields(doc)) {
      if (f === 1) path = v.toString();
      if (f === 2) occurrences.push(v);
    }
    for (const o of occurrences) {
      let range = [];
      let symbol = "";
      let roles = 0;
      for (const [f, v] of fields(o)) {
        if (f === 1) range = typeof v === "number" ? [...range, v] : packed(v);
        if (f === 2) symbol = v.toString();
        if (f === 3) roles = v;
      }
      if (!symbol || symbol.startsWith("local ")) continue;
      const at = { path, line: range[0] + 1 };
      if (roles & 1) defs.set(symbol, at);
      else (refs.get(symbol) ?? refs.set(symbol, []).get(symbol)).push(at);
    }
  }
  return [...defs].map(([symbol, d]) => ({ ...d, refs: refs.get(symbol) ?? [] }));
}

function tsReferences(repo, typescript, symbols) {
  const ts = createRequire(join(resolve(typescript), "package.json"))("typescript");
  const root = resolve(repo);
  const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config ?? {}, ts.sys, root);
  const names = [...new Set([...parsed.fileNames, ...[...symbols.keys()].map((p) => join(root, p))])];
  const options = { ...parsed.options, allowJs: true, noEmit: true, baseUrl: parsed.options.baseUrl ?? root };
  const service = ts.createLanguageService({
    getScriptFileNames: () => names,
    getScriptVersion: () => "1",
    getScriptSnapshot: (f) => (ts.sys.fileExists(f) ? ts.ScriptSnapshot.fromString(ts.sys.readFile(f)) : undefined),
    getCurrentDirectory: () => root,
    getCompilationSettings: () => options,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
  });
  const program = service.getProgram();
  return (path, symbol) => {
    const file = join(root, path);
    const sf = program.getSourceFile(file);
    if (!sf) return [];
    const name = symbol.name.split(".").pop();
    const from = sf.getPositionOfLineAndCharacter(symbol.line - 1, 0);
    const pos = sf.text.indexOf(name, from);
    return (service.findReferences(file, pos) ?? []).flatMap((r) =>
      r.references
        .filter((x) => !x.isDefinition && !x.fileName.includes("node_modules"))
        .map((x) => ({ path: relative(root, x.fileName), line: program.getSourceFile(x.fileName).getLineAndCharacterOfPosition(x.textSpan.start).line + 1 })),
    );
  };
}

/** The innermost definition that holds a line. */
const holder = (symbols, line) => symbols.filter((s) => s.line <= line && line <= s.end).sort((a, b) => a.end - a.line - (b.end - b.line))[0];

function tasks(language, repo, with_, kind, out, skip) {
  const symbols = new Map();
  for (const p of listFiles(repo)) {
    if (classify(p) !== "code" || langOf(p) !== (language === "ts" ? "js" : "rust")) continue;
    const f = readFact(repo, p);
    if (f) symbols.set(p, read(p, f.text).symbols);
  }
  const rust = language === "rust" ? rustReferences(repo, with_) : null;
  const tsRefs = language === "ts" ? tsReferences(repo, with_, symbols) : null;
  const name = basename(resolve(repo));
  // A fixed order that no one chose: by the hash of the name.
  const order = (id) => createHash("sha256").update(id).digest("hex");
  const candidates = [];
  for (const [path, list] of symbols) {
    if (/(^|\/)(tests?|benches)\/|\.test\./.test(path)) continue;
    for (const s of list) if ((s.kind === "function" || s.kind === "method") && !s.name.startsWith("(")) candidates.push({ path, s, id: `${path}#${s.name}` });
  }
  candidates.sort((a, b) => (order(a.id) < order(b.id) ? -1 : 1));
  const chosen = [];
  for (const c of candidates) {
    if (chosen.length === PER_REPOSITORY) break;
    if (skip.includes(c.path)) continue;
    const found = rust ? rust.filter((d) => d.path === c.path && d.line >= c.s.line && d.line <= c.s.end && holder(symbols.get(c.path), d.line) === c.s).sort((a, b) => a.line - b.line)[0]?.refs ?? [] : tsRefs(c.path, c.s);
    const callers = new Set();
    let skipped = false;
    for (const r of found) {
      if (skip.includes(r.path)) skipped = true;
      const h = holder(symbols.get(r.path) ?? [], r.line);
      if (h && `${r.path}#${h.name}` !== c.id) callers.add(`${r.path}#${h.name}`);
    }
    if (!skipped && callers.size >= 2 && callers.size <= 12) chosen.push({ c, callers: [...callers].sort() });
  }
  const commit = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"]).toString().trim();
  mkdirSync(out, { recursive: true });
  const id = (i) => `${name}-${String(i + 1).padStart(2, "0")}`;
  const write = (file, value) => writeFileSync(join(out, file), `${JSON.stringify(value, null, 2)}\n`);
  write(`${name}.tasks.json`, {
    repository: name,
    commit,
    kind,
    tasks: chosen.map((x, i) => ({
      id: id(i),
      ask: `You are about to change \`${x.c.s.name}\` in ${x.c.path}. List every function, method and test that uses it directly (not through another), each as <file path from the repository's root>#<name>. Write a method as Type::name in Rust and Class.name in TypeScript or JavaScript, a test by its title. Change nothing.`,
    })),
  });
  write(`${name}.expected.json`, { repository: name, commit, kind, tasks: chosen.map((x, i) => ({ id: id(i), target: x.c.id, expected: x.callers })) });
  console.log(`${name}: ${chosen.length} tasks, ${chosen.reduce((n, x) => n + x.callers.length, 0)} expected links, at ${commit.slice(0, 7)}`);
}

function runs(expected, answers) {
  const want = new Map();
  for (const file of expected) {
    const e = JSON.parse(readFileSync(file, "utf8"));
    for (const t of e.tasks) want.set(t.id, { ...t, repo: e.kind });
  }
  // The same link however it was written: without the map's `code:<repository>/` in front.
  const plain = (x) => x.trim().replace(/^code:[^/]+\//, "").replace(/^\.\//, "");
  return JSON.parse(readFileSync(answers, "utf8")).map((a) => {
    const t = want.get(a.id);
    if (!t) throw new Error(`no task ${a.id}`);
    return { task: a.id, repo: t.repo, arm: a.arm, expected: t.expected, found: a.found.map(plain), ms: a.ms, tokens: a.tokens };
  });
}

const [command, ...args] = process.argv.slice(2);
if (command === "tasks") {
  const [language, repo, with_, kind, out, ...skip] = args;
  tasks(language, repo, with_, kind, out, skip);
} else if (command === "runs") {
  const at = args.indexOf("--");
  console.log(JSON.stringify(runs(args.slice(0, at), args[at + 1]), null, 1));
}
