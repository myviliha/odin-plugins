/**
 * What a piece of work changed in a repository, by definition (ODIN-1139): the state it started from is read out of git, both states are
 * scanned, and each changed file says which definitions are new, gone, changed inside, or changed in what their callers can notice.
 * Names and links only. When it cannot be told, a file says so and ODIN picks more tests. Standard library only.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { MAX_LINKS, MAX_SYMBOLS, scanRepo } from "./build.mjs";
import { classify, listFiles, MAX_BYTES, MAX_CODE_BYTES, readFact, sha256 } from "./files.mjs";
import { saidBy, tokens } from "./lex.mjs";
import { LANGUAGES } from "./languages.mjs";
import { langOf } from "./symbols.mjs";

const git = (repo, args, encoding = "utf8") => execFileSync("git", ["-C", repo, ...args], { encoding, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], timeout: 60000 });
const quiet = (repo, args) => {
  try {
    return git(repo, args).trim();
  } catch {
    return "";
  }
};

export const topOf = (dir) => quiet(dir, ["rev-parse", "--show-toplevel"]);

/** The repository's name on the map: its folder's, and for a work tree the folder of the repository it belongs to. */
export function nameOf(repo) {
  const common = quiet(repo, ["rev-parse", "--git-common-dir"]);
  const dir = common && resolve(repo, common);
  return dir && basename(dir) === ".git" ? basename(dirname(dir)) : basename(repo);
}

const MAIN = ["develop", "main", "master"];

/**
 * The commit this work started from: where it left the nearest of the main branches. On a main branch itself, or on a commit of it that a
 * pipeline took out, with nothing unsaved, the work is its last commit: a merge counts as what it brought. Null when there is none.
 */
export const baseOf = (repo, given) => startOf(repo, given).base;

/** That commit, and `last` where it is only the one before: a push of several commits brought more. */
function startOf(repo, given) {
  if (given) return { base: quiet(repo, ["merge-base", "HEAD", given]) || null };
  const own = quiet(repo, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]).replace(/^origin\//, "");
  const main = [...new Set([...MAIN, ...(own ? [own] : [])])];
  const on = quiet(repo, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const head = quiet(repo, ["rev-parse", "--verify", "-q", "HEAD"]);
  // The branch one stands on is always as far as one is: it says nothing.
  const found = ["origin/HEAD", ...main.map((b) => `origin/${b}`), ...main.filter((b) => b !== on)].flatMap((ref) => {
    const at = quiet(repo, ["merge-base", "HEAD", ref]);
    return at ? [{ at, far: Number(quiet(repo, ["rev-list", "--count", `${at}..HEAD`])) }] : [];
  });
  const near = found.sort((a, b) => a.far - b.far)[0]?.at ?? (main.includes(on) ? head : "");
  if (near && near === head && (!on || main.includes(on)) && !changedPaths(repo, head).length) return { base: quiet(repo, ["rev-parse", "--verify", "-q", "HEAD^1"]) || null, last: true };
  return { base: near || null };
}

const flagged = (repo) => split(git(repo, ["ls-files", "-v", "-z"])).filter((l) => /^[a-zS] /.test(l));
/** Files git holds and was told not to look at: assumed unchanged (a small letter), or not taken out (S). */
export const unseen = (repo) => flagged(repo).map((l) => l.slice(2));
/** Those of them that are not as they were at `base`. One that is not here was deleted, unless git was told not to take it out. */
const hidden = (repo, base) =>
  flagged(repo).flatMap((l) => {
    const p = l.slice(2);
    const here = existsSync(join(repo, p));
    if (!here && /^s/i.test(l)) return [];
    return (here ? quiet(repo, ["hash-object", "--", p]) : "") === quiet(repo, ["rev-parse", "--verify", "-q", `${base}:${p}`]) ? [] : [p];
  });

/** Every path that differs from `base`, saved, staged or new; a renamed file is one gone and one new. */
export function changedPaths(repo, base) {
  const all = [...split(git(repo, ["diff", "--name-only", "--no-renames", "-z", base])), ...hidden(repo, base), ...untracked(repo)];
  return [...new Set(all)].sort();
}
const split = (raw) => raw.split("\0").filter(Boolean);
/** Files git does not hold and does not ignore. What a tool put there is no work of anyone's; one of these that git holds is. */
export const untracked = (repo) => split(git(repo, ["ls-files", "-o", "--exclude-standard", "-z"])).filter((p) => !/(^|\/)(node_modules|\.odin|\.next)\//.test(p));

/** The repository as it was at `base`, for the scanner: only what changed is read out of git. */
function before(repo, base, changed) {
  const was = new Map();
  for (const p of changed) {
    try {
      was.set(p, git(repo, ["show", `${base}:${p}`], "buffer"));
    } catch {
      // It was not there.
    }
  }
  const set = new Set(changed);
  return {
    list: (r) => [...listFiles(r).filter((p) => !set.has(p)), ...was.keys()].sort(),
    read: (r, p) => {
      if (!set.has(p)) return readFact(r, p);
      const buf = was.get(p);
      if (!buf || buf.includes(0) || buf.length > (classify(p) === "code" ? MAX_CODE_BYTES : MAX_BYTES)) return null;
      return { size: buf.length, hash: sha256(buf), text: buf.toString("utf8") };
    },
  };
}

const words = (text) => text.match(/[A-Za-z_$][\w$]*/g) ?? [];
/** Tokens as one line, the same for every layout of them. */
const written = (toks, lang) => toks.map((t, i) => `${i && (lang === "js" || (t.t !== "p" && toks[i - 1].t !== "p")) ? " " : ""}${t.t === "str" ? JSON.stringify(t.v) : t.v}`).join("");
const is = (t, v) => t?.v === v && t.t !== "str";
/** Code to compare. In JavaScript a comma before a closing bracket is the layout's; in Rust `(1,)` is not `(1)`. */
const codeOf = (lang, t) => t.flatMap((x, i) => (lang === "js" && is(x, ",") && t[i + 1]?.t === "p" && /^[)\]}]$/.test(t[i + 1].v) ? [] : [saidBy(x)])).join("");
/** Past the bracket that opens at `i`. */
function past(t, i) {
  let deep = 0;
  for (let k = i; k < t.length; k++) {
    if (t[k].t !== "p") continue;
    if (/^[{([]$/.test(t[k].v)) deep++;
    if (/^[})\]]$/.test(t[k].v) && !--deep) return k + 1;
  }
  return t.length;
}
/** What a language with a module of its own says of its files, by one word: `importEnd`, `names`, `mark` (languages.mjs). */
const told = (what) => Object.fromEntries(Object.entries(LANGUAGES).map(([lang, l]) => [lang, l.change[what]]));
/** The last token of the import that begins at token `i`; undefined where none does. */
const IMPORT = {
  ...told("importEnd"),
  js(t, i) {
    if (is(t[i - 1], ".")) return undefined;
    /** From where the module is named: that name, what is said of it, and the semicolon. */
    const named = (k) => {
      let end = k;
      if (is(t[end + 1], "with") && is(t[end + 2], "{")) end = past(t, end + 2) - 1;
      return is(t[end + 1], ";") ? end + 1 : end;
    };
    if (is(t[i], "import")) {
      let k = i + 1;
      while (t[k] && t[k].t !== "str") {
        if (is(t[k], "{")) k = past(t, k);
        else if (t[k].t === "id" || /^[,*]$/.test(t[k].v)) k++;
        else return undefined;
      }
      return t[k] ? named(k) : undefined;
    }
    if (!is(t[i], "export")) return undefined;
    let k = is(t[i + 1], "type") ? i + 2 : i + 1;
    if (is(t[k], "{")) k = past(t, k);
    else if (is(t[k], "*")) k += is(t[k + 1], "as") ? 3 : 1;
    else return undefined;
    if (is(t[k], "from") && t[k + 1]?.t === "str") return named(k + 1);
    return is(t[k], ";") ? k : k - 1;
  },
  rust(t, i) {
    let k = i;
    if (is(t[k], "pub")) k = is(t[k + 1], "(") ? past(t, k + 1) : k + 1;
    if (!is(t[k], "use") || is(t[k + 1], "<")) return undefined;
    while (t[k] && !is(t[k], ";")) k++;
    return Math.min(k, t.length - 1);
  },
};
const COMMENTS = /^(\/\/|\/\*|\*)/;
const COMMENT = { ...told("comment"), js: COMMENTS, rust: COMMENTS };
const MARK = { ...told("mark"), js: /^@/, rust: /^#\[/ };

/** The parts of a list, split at the commas that stand in no bracket. */
function parts(s) {
  const out = [""];
  let deep = 0;
  for (const c of s) {
    if (c === "{") deep++;
    if (c === "}") deep--;
    if (c === "," && !deep) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((p) => p.trim()).filter(Boolean);
}
const renamed = (s) => {
  const [, name, as] = s.match(/^(?:type\s+)?(.+?)(?:\s+as\s+([\w$]+))?$/s) ?? [];
  return [as ?? name, name];
};
/**
 * The names an import gives a file and where each comes from: [[name, source]]. Null where the names do not say all of it: everything of a
 * module, a file run for its effect, a name handed on to others.
 */
const NAMES = {
  ...told("names"),
  js(text) {
    const [, clause, , from] = text.match(/^import\s+(?:type\s+)?([^'"]+?)\s*\bfrom\s*(['"])([^'"]+)\2\s*(?:with\s*\{[^}]*\})?\s*;?$/) ?? [];
    if (!clause) return null;
    return parts(clause).flatMap((p) => {
      if (p.startsWith("{")) return parts(p.slice(1, p.lastIndexOf("}"))).map((x) => [renamed(x)[0], `${from} ${renamed(x)[1]}`]);
      return p.startsWith("*") ? [[renamed(p)[0], `${from} *`]] : [[p, `${from} default`]];
    });
  },
  rust(text) {
    if (!/^use\s/.test(text) || text.includes("*")) return null;
    const walk = (at, s) => {
      const open = s.indexOf("{");
      if (open >= 0) return parts(s.slice(open + 1, s.lastIndexOf("}"))).flatMap((p) => walk(at + s.slice(0, open), p));
      const [as, name] = renamed(s);
      const path = at + name;
      const last = path.replace(/::self$/, "").split("::").at(-1);
      return [[as === name ? last : as, path]];
    };
    return walk("", text.replace(/^use\s+/, "").replace(/;.*$/s, "").trim());
  },
};

/** The names a file uses anywhere but in its imports. */
function wordsBut(lang, text) {
  const all = tokens(text, lang).tokens;
  const out = new Set();
  for (let i = 0; i < all.length; i++) {
    const end = IMPORT[lang](all, i);
    if (end !== undefined) i = end;
    else if (all[i].t === "id") out.add(all[i].v);
    else if (all[i].t === "str") for (const w of words(all[i].v)) out.add(w);
  }
  return out;
}

/**
 * A file's text outside its definitions: its imports, one by one, and the rest as tokens, so no comment, line break or bracket alone counts
 * and nothing else is lost. And what stands right above each definition (`#[test]`, a decorator), which belongs to it.
 */
function around(lang, text, symbols) {
  const lines = text.split("\n");
  const taken = new Uint8Array(lines.length + 2);
  for (const s of symbols) for (let n = s.line; n <= Math.min(s.end ?? s.line, lines.length); n++) taken[n] = 1;
  const above = new Map();
  for (const s of symbols) {
    const marks = [];
    for (let n = s.line - 1; n > 0 && !taken[n]; n--) {
      const line = lines[n - 1].trim();
      if (!MARK[lang].test(line) && !COMMENT[lang].test(line)) break;
      if (MARK[lang].test(line)) {
        marks.push(line);
        taken[n] = 2;
      }
    }
    above.set(s.name, marks.join("\n"));
  }
  const names = new Map();
  const others = [];
  const code = [];
  const spoken = LANGUAGES[lang]?.change.loads ? wordsBut(lang, text) : null;
  const left = tokens(text, lang).tokens.filter((t) => !taken[t.line]);
  for (let i = 0; i < left.length; i++) {
    const end = IMPORT[lang](left, i);
    if (end === undefined) {
      code.push(left[i]);
      continue;
    }
    const line = written(left.slice(i, end + 1), lang);
    const found = NAMES[lang](line);
    if (found) for (const [name, source] of found) (names.get(name) ?? names.set(name, []).get(name)).push(source);
    else others.push(line);
    i = end;
  }
  // What is loaded for its effect is loaded in the order it stands in.
  const effects = others.filter((l) => /^import\s*["']/.test(l));
  return { names, others: [...others.filter((l) => !effects.includes(l)).sort(), ...effects].join("\n"), code: codeOf(lang, code), used: new Set(code.flatMap((t) => (t.t === "id" ? [t.v] : []))), above, spoken };
}

/**
 * The names whose import means something else now, and `rest` where that can reach the whole file. One that is only new meant nothing
 * before, and one that is only gone means nothing now, unless the text has the name all the same.
 */
function moved(lang, a, b, was, now) {
  const touched = new Set();
  let rest = a.others !== b.others;
  let same = !rest;
  const [old, cur] = [new Set(words(was)), new Set(words(now))];
  // Where an import runs as it is met, the last of two that give the same name is the one that counts.
  const imports = (x, name) => (x.spoken || !x.names.has(name) ? x.names.get(name) : [...x.names.get(name)].sort())?.join("\n");
  for (const name of new Set([...a.names.keys(), ...b.names.keys()])) {
    const [from, to] = [imports(a, name), imports(b, name)];
    if (from === to) continue;
    same = false;
    // Where taking in a module runs it and hands its names on: another source, and one that comes or goes and is used nowhere here.
    if (b.spoken && ((from !== undefined && to !== undefined) || !(from === undefined ? b : a).spoken.has(name))) rest = true;
    if (from === undefined ? !old.has(name) : to === undefined ? !cur.has(name) : false) continue;
    touched.add(name);
    // A trait is used by calling what it gives, and its own name need not stand there.
    if (b.used.has(name) || (lang === "rust" && /^([A-Z]|_$)/.test(name))) rest = true;
  }
  return { touched, rest, same };
}

/** Comments a tool obeys: `// @vitest-environment jsdom`, `@jsx h`. */
const pragmas = (lang, text) => (lang === "js" && /@(vitest|jest|jsx|swc|babel|esbuild)/.test(text) ? tokens(text, lang).comments.flatMap((c) => c.text.match(/@(?:vitest|jest|jsx|swc|babel|esbuild)[^\n*]*/g) ?? []).map((c) => c.trim()).join("\n") : "");

/** What a definition calls, or a file's top level, in words that can be compared. */
const said = (of, links = of.links ?? []) => JSON.stringify([links.map((l) => [l.to, l.name, l.kind]), of.maybe ?? [], Boolean(of.cut)]);

/** A file that is as it was and means something else now: a name in it leads to another definition, because another file came or went. */
function led(path, was, now, own) {
  const old = new Map(was.symbols.map((s) => [s.name, said(s)]));
  const symbols = now.symbols.filter((s) => old.get(s.name) !== said(s)).map((s) => ({ name: s.name, kind: s.kind, was: "inside", ...callsOf(s.links, s, own) }));
  return { path, read: true, ...(said(was, was.refs) === said(now, now.refs) ? {} : { rest: true }), ...callsOf(now.refs ?? [], now, own), symbols };
}

/** On a file's change, and never sent: whether what it takes in is as it was. */
export const SAME_IMPORTS = Symbol("same imports");
/** The same: its text before. */
export const WAS = Symbol("was");

/** How one file changed. `was` and `now` are { item, text }, either missing when the file was not there. */
export function fileChange(path, was, now, own = (to) => to) {
  const lang = langOf(path);
  // A file with more definitions than are read cannot be compared.
  const known = (x) => !x || (x.item?.symbols && x.item.symbols.length < MAX_SYMBOLS);
  if (!lang || !known(was) || !known(now) || (!was && !now)) return { path, read: false, symbols: [] };
  const old = new Map((was?.item.symbols ?? []).map((s) => [s.name, s]));
  const cur = new Map((now?.item.symbols ?? []).map((s) => [s.name, s]));
  const a = around(lang, was?.text ?? "", [...old.values()]);
  const b = around(lang, now?.text ?? "", [...cur.values()]);
  const { touched, rest: wide, same } = was && now ? moved(lang, a, b, was.text, now.text) : { touched: new Set(), rest: false, same: true };
  let rest = wide || Boolean(was && now && (a.code !== b.code || pragmas(lang, was.text) !== pragmas(lang, now.text)));
  const lines = now?.text.split("\n") ?? [];
  const mentions = (s) => touched.size > 0 && words(lines.slice(s.line - 1, s.end ?? s.line).join("\n")).some((w) => touched.has(w));
  const say = (s, how) => ({ name: s.name, kind: s.kind, was: how, ...callsOf(s.links, s, own) });
  const symbols = [];
  const before = was?.text.split("\n") ?? [];
  const code = (text) => codeOf(lang, tokens(text, lang).tokens);
  // What stands on a definition's own lines and is not of it: a call behind its last bracket, another statement before it.
  const beside = (o, s) => {
    const [first, end] = [(l, d) => l[d.line - 1] ?? "", (l, d) => l[(d.end ?? d.line) - 1] ?? ""];
    const behind = (text) => text.slice(text.lastIndexOf("}") + 1);
    const whole = LANGUAGES[lang]?.change.wholeLines;
    if (whole && o.hash !== s.hash) return false;
    if (o.hash === s.hash) return code(first(before, o)) !== code(first(lines, s)) || code(end(before, o)) !== code(end(lines, s));
    return code(behind(end(before, o))) !== code(behind(end(lines, s))) && end(before, o).includes("}") && end(lines, s).includes("}");
  };
  for (const s of cur.values()) {
    const o = old.get(s.name);
    if (o && !rest && beside(o, s)) rest = true;
    if (!o) symbols.push(say(s, "new"));
    else if (a.above.get(s.name) !== b.above.get(s.name) || o.kind !== s.kind) symbols.push(say(s, "outside"));
    else if (o.hash !== s.hash) symbols.push(say(s, o.sig && o.sig === s.sig ? "inside" : "outside"));
    // The same text and another meaning: what it calls stands elsewhere now, because another file of this change says so.
    else if (mentions(s) || said(o) !== said(s)) symbols.push(say(s, "inside"));
  }
  // The top level the same way. What it only loads is told by the imports, where those are others now (`moved`).
  const top = (item) => said(item, (item.refs ?? []).filter((l) => same || l.name));
  if (was && now && top(was.item) !== top(now.item)) rest = true;
  for (const o of old.values()) if (!cur.has(o.name)) symbols.push({ name: o.name, kind: o.kind, was: "gone" });
  // The code is another one and nothing above says where: the file as a whole changed.
  if (was && now && !rest && !symbols.length && code(was.text) !== code(now.text)) rest = true;
  return { path, read: true, [SAME_IMPORTS]: same, [WAS]: was?.text ?? "", ...(rest ? { rest: true } : {}), ...(now ? callsOf(now.item.refs ?? [], now.item, own) : {}), symbols };
}

/** What a definition, or a file's own top level, calls: the known links, the names that could not be told, and whether that is all. */
function callsOf(links, of, own) {
  return { links: links.slice(0, MAX_LINKS).map((l) => ({ path: own(l.to), name: l.name, kind: l.kind })), maybe: of.maybe ?? [], ...(of.cut ? { cut: true } : {}) };
}

/** A whole file as a scan read it, in the words a question uses. */
export const fileOf = (item, own) => ({ path: item.path, read: true, ...callsOf(item.refs ?? [], item, own), symbols: item.symbols.map((s) => ({ name: s.name, kind: s.kind, ...callsOf(s.links, s, own) })) });

/** The whole change: { name, base, scan (as it was), now, files, own }. `null` when the repository has nothing to compare with. */
export function changeOf(repo, { base: given, name = nameOf(repo) } = {}) {
  const { base, last } = startOf(repo, given);
  if (!base) return null;
  const changed = changedPaths(repo, base);
  if (!changed.length) return { name, base, files: [] };
  const view = before(repo, base, changed);
  const scan = scanRepo(repo, name, view);
  const now = scanRepo(repo, name);
  const root = `code:${name}/`;
  const own = (to) => (to.startsWith(root) ? to.slice(root.length) : to);
  const of = (s) => new Map(s.items.map((i) => [i.id, i]));
  const [old, cur] = [of(scan), of(now)];
  const side = (items, read, p) => {
    const fact = read(repo, p);
    return fact ? { item: items.get(root + p), text: fact.text } : undefined;
  };
  const work = new Set(changed);
  const others = now.items.filter((i) => i.mark && !work.has(i.path) && old.get(i.id)?.mark && old.get(i.id).mark !== i.mark).map((i) => led(i.path, old.get(i.id), i, own));
  return { name, base, last: Boolean(last), scan, now, own, changed: changed.length, files: [...changed.map((p) => fileChange(p, side(old, view.read, p), side(cur, readFact, p), own)), ...others] };
}
