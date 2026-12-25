#!/usr/bin/env node
/**
 * The code reader's links graded against a compiler (ODIN-1038, ODIN-1039): every place the reader linked, and every call it did not, is
 * compared with where the compiler says the name leads. TypeScript: the project's own compiler. Rust: the index rust-analyzer writes
 * (`rust-analyzer scip <repository> --output index.scip`). Nothing is sent. Not part of the plugin.
 *   node tools/grade-links.mjs rust <repository> <index.scip> [--list class]
 *   node tools/grade-links.mjs ts <repository> <folder of the typescript package> [--list class]
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { classify, listFiles, readFact } from "../odin/scan/files.mjs";
import { resolveRepo } from "../odin/scan/resolve.mjs";
import { langOf, read } from "../odin/scan/symbols.mjs";

/** The fields of one protobuf message: [field number, value or bytes]. */
export function* fields(buf) {
  let i = 0;
  const num = () => {
    let v = 0;
    let shift = 1;
    for (;;) {
      const b = buf[i++];
      v += (b & 127) * shift;
      if (b < 128) return v;
      shift *= 128;
    }
  };
  while (i < buf.length) {
    const tag = num();
    const wire = tag & 7;
    if (wire === 0) yield [tag >>> 3, num()];
    else if (wire === 2) {
      const n = num();
      yield [tag >>> 3, buf.subarray(i, i + n)];
      i += n;
    } else i += wire === 1 ? 8 : 4;
  }
}

export const packed = (b) => {
  const out = [];
  for (let i = 0, v = 0, shift = 1; i < b.length; i++) {
    v += (b[i] & 127) * shift;
    shift *= 128;
    if (b[i] < 128) {
      out.push(v);
      v = 0;
      shift = 1;
    }
  }
  return out;
};

/** From rust-analyzer's SCIP index: "path:line:name" -> the definitions it leads to (empty: outside the repository). */
function rustTruth(repo, index) {
  const defs = new Map();
  const refs = [];
  for (const [field, doc] of fields(readFileSync(index))) {
    if (field !== 2) continue;
    let path = "";
    const occurrences = [];
    for (const [f, v] of fields(doc)) {
      if (f === 1) path = v.toString();
      if (f === 2) occurrences.push(v);
    }
    let lines;
    try {
      lines = readFileSync(join(repo, path), "utf8").split("\n").map((l) => Buffer.from(l));
    } catch {
      continue;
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
      const line = range[0];
      const name = lines[line]?.subarray(range[1], range.length === 3 ? range[2] : range[3]).toString();
      if (!name || !symbol) continue;
      const key = symbol.startsWith("local ") ? `${path} ${symbol}` : symbol;
      if (roles & 1) (defs.get(key) ?? defs.set(key, []).get(key)).push({ path, line: line + 1, local: symbol.startsWith("local ") });
      // By the byte column, so two things of one name on a line are not taken for each other.
      else refs.push({ path, line: line + 1, col: range[1], key });
    }
  }
  const truth = new Map();
  for (const r of refs) {
    const at = `${r.path}:${r.line}:${r.col}`;
    const list = truth.get(at) ?? truth.set(at, []).get(at);
    list.push(...(defs.get(r.key) ?? []));
  }
  return truth;
}

/** The same from the TypeScript compiler, for the places asked about. */
function tsTruth(repo, typescript, paths, sites) {
  const ts = createRequire(join(resolve(typescript), "package.json"))("typescript");
  const root = resolve(repo);
  const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config ?? {}, ts.sys, root);
  const names = [...new Set([...parsed.fileNames, ...paths.map((p) => join(root, p))])];
  const program = ts.createProgram(names, { ...parsed.options, allowJs: true, noEmit: true, baseUrl: parsed.options.baseUrl ?? root });
  const checker = program.getTypeChecker();
  const wanted = new Map();
  for (const s of sites) (wanted.get(s.path) ?? wanted.set(s.path, new Set()).get(s.path)).add(s.off);
  const truth = new Map();
  const lineOf = (sf, pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  for (const [path, keys] of wanted) {
    const sf = program.getSourceFile(join(root, path));
    if (!sf) continue;
    const visit = (n) => {
      if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) {
        const off = n.getStart(sf);
        if (keys.has(off)) {
          const key = String(off);
          let symbol = checker.getSymbolAtLocation(n);
          if (ts.isShorthandPropertyAssignment(n.parent)) symbol = checker.getShorthandAssignmentValueSymbol(n.parent);
          if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
          // A declaration's own name is not a use of it.
          if (symbol && !(n.parent.name === n && symbol.declarations?.includes(n.parent) && !ts.isShorthandPropertyAssignment(n.parent))) {
            const at = `${path}:${key}`;
            const list = truth.get(at) ?? truth.set(at, []).get(at);
            for (const d of symbol.declarations ?? []) {
              const file = d.getSourceFile();
              const rel = relative(root, file.fileName);
              if (rel.startsWith("..") || rel.includes("node_modules")) continue;
              // Something declared inside a function belongs to it: it is not a definition the map holds.
              let inner = false;
              for (let p = d.parent; p; p = p.parent) if (ts.isFunctionLike(p)) inner = true;
              list.push({ path: rel, line: lineOf(file, (d.name ?? d).getStart(file)), local: inner || ts.isParameter(d) || ts.isBindingElement(d) });
            }
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return truth;
}

/** The key the compiler's answers are under: the file, the line and the byte column (Rust), or the file and the offset (TypeScript). */
function placer(language, repo) {
  if (language === "ts") return (s) => `${s.path}:${s.off}`;
  const files = new Map();
  return (s) => {
    const text = files.get(s.path) ?? files.set(s.path, readFileSync(join(repo, s.path), "utf8")).get(s.path);
    const start = text.lastIndexOf("\n", s.off - 1) + 1;
    return `${s.path}:${s.line}:${Buffer.byteLength(text.slice(start, s.off))}`;
  };
}

export function grade(language, repo, with_, { list } = {}) {
  const paths = listFiles(repo).filter((p) => classify(p) === "code");
  const files = new Map();
  const manifests = {};
  for (const p of listFiles(repo)) if (p.endsWith("Cargo.toml")) manifests[p] = readFact(repo, p)?.text ?? "";
  for (const p of paths) {
    const f = langOf(p) === (language === "ts" ? "js" : "rust") ? readFact(repo, p) : null;
    if (f) files.set(p, read(p, f.text));
  }
  const sites = [];
  resolveRepo(files, { manifests, sites });
  const truth = language === "ts" ? tsTruth(repo, with_, [...files.keys()], sites) : rustTruth(repo, with_);
  const table = {};
  const shown = [];
  const place = placer(language, repo);
  for (const s of sites) {
    const row = (table[s.class] ??= { sites: 0, right: 0, wrong: 0, ungraded: 0, in_repo: 0, outside: 0 });
    row.sites += 1;
    const found = truth.get(place(s));
    let verdict;
    if (!found) verdict = "ungraded";
    else if (s.to) verdict = found.some((d) => d.path === s.to.path && d.line >= s.to.line && d.line <= s.to.end) ? "right" : "wrong";
    // Not linked: whether the compiler knows a definition of this repository the map could have linked.
    else verdict = found.some((d) => !d.local) ? "in_repo" : "outside";
    row[verdict] += 1;
    if (list === s.class && (verdict === "wrong" || verdict === "in_repo")) shown.push(`${s.path}:${s.line} ${s.name}${s.to ? ` -> ${s.to.path}:${s.to.line}` : ""} | compiler: ${found.filter((d) => !d.local).map((d) => `${d.path}:${d.line}`).join(", ") || "outside or local"}`);
  }
  return { table, shown };
}

const [language, repo, with_, flag, cls] = process.argv.slice(2);
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href && language && repo && with_) {
  const { table, shown } = grade(language, repo, with_, { list: flag === "--list" ? cls : undefined });
  console.log(JSON.stringify(table));
  for (const l of shown) console.log(l);
}
