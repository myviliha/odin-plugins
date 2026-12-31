/**
 * What a Python project's settings say of its code (ODIN-1151): where its modules stand, the programs and plugins it gives, and how pytest is
 * set up. pyproject.toml, pytest.ini, tox.ini, setup.cfg and setup.py, read as text. Pure functions; standard library only.
 */
import { posix } from "node:path";

export const MANIFEST = /(^|\/)(pyproject\.toml|\.?pytest\.(ini|toml)|tox\.ini|setup\.cfg|setup\.py)$/;

const dirOf = (p) => (posix.dirname(p) === "." ? "" : posix.dirname(p));
const join = (dir, p) => {
  const path = posix.normalize(dir ? `${dir}/${p}` : p).replace(/^\.\/?|\/$/g, "");
  return path.startsWith("..") ? "" : path;
};

/** A settings file as section -> key -> its value as it is written, over several lines where it goes on. */
function sections(text, toml) {
  const out = new Map([["", new Map()]]);
  let at = out.get("");
  let key = null;
  let deep = 0;
  for (const line of text.split(/\r?\n/)) {
    const plain = line.replace(/^\s*[#;].*$/, "");
    if (key && !toml && !plain.trim()) continue; // a comment or an empty line between the lines of a value
    if (key && (toml ? deep > 0 : /^\s+\S/.test(plain))) {
      at.set(key, `${at.get(key)}\n${plain}`);
      if (toml) deep += count(plain);
      continue;
    }
    key = null;
    const head = plain.match(/^\s*\[{1,2}([^[\]]+)\]{1,2}\s*(#.*)?$/)?.[1];
    if (head) {
      const name = head.replace(/["'\s]/g, "");
      if (!out.has(name)) out.set(name, new Map());
      at = out.get(name);
      continue;
    }
    const sign = plain.search(/[=:]/);
    const name = plain.slice(0, Math.max(0, sign)).trim().replace(/^["']|["']$/g, "");
    if (!/^[\w.\- ]+$/.test(name)) continue;
    const said = plain.slice(sign + 1).trim();
    key = name;
    at.set(key, said);
    deep = toml ? count(said) : 0;
  }
  return out;
}
/** How many brackets a line leaves open, those in texts left out. */
const count = (line) => [...line.replace(/"[^"]*"|'[^']*'/g, "").replace(/#.*$/, "")].reduce((n, c) => n + (c === "[" || c === "{" ? 1 : c === "]" || c === "}" ? -1 : 0), 0);
/** The words of a value: the texts of a list, or what stands between spaces. */
const listed = (raw = "", toml = false) => (toml ? [...raw.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)].map((m) => m[1] ?? m[2]) : [raw]).flatMap((s) => s.split(/[\s,]+/)).filter(Boolean);

const ENTRY = /(?<![\w.-])([\w.-]+)\s*=\s*["']?([\w.]+(?::[\w.]+)?)/g;
const ROOTS = [/package[-_]dir[\s"'=:{]*([\w./-]+)/g, /\bwhere["']?\s*=[\s["']*([\w./-]+)/g, /\bfrom\s*=\s*["']([\w./-]+)["']/g, /\bPYTHONPATH["']?\s*[=:]\s*["']?(?:\{\w+\}\/?)?([\w./-]+)/g];

/** All settings of a repository: `manifests` maps their paths to their texts. */
export function pythonSettings(manifests) {
  const roots = new Set();
  const scripts = new Map(); // a program's or a plugin's name -> [{ target }]
  const set = []; // How pytest is set up, by folder.
  const homes = new Set();
  const entry = (name, target) => (scripts.get(name) ?? scripts.set(name, []).get(name)).push({ target });
  for (const [path, text] of Object.entries(manifests)) {
    if (!MANIFEST.test(path)) continue;
    const dir = dirOf(path);
    const name = posix.basename(path);
    if (name === "pyproject.toml" || name.startsWith("setup.")) homes.add(dir);
    for (const re of ROOTS) for (const m of text.matchAll(re)) roots.add(join(dir, m[1]));
    if (name === "setup.py") {
      for (const [, one] of text.matchAll(/["']([\w.-]+\s*=\s*[\w.]+(?::[\w.]+)?)["']/g)) for (const [, n, to] of one.matchAll(ENTRY)) entry(n, to);
      if (/pytest11/.test(text)) set.push({ dir: "", plugins: [...text.matchAll(/=\s*([\w.]+)["']/g)].map((m) => m[1]) });
      continue;
    }
    const toml = name.endsWith(".toml");
    const all = sections(text, toml);
    for (const [head, keys] of all) {
      if (!/^project\.(gui-)?scripts$|^project\.entry-points\.|^tool\.poetry\.(scripts|plugins\.)|^options\.entry_points$/.test(head)) continue;
      for (const [key, raw] of keys) {
        const found = toml ? [[key, listed(raw, true)[0]]] : [...raw.matchAll(ENTRY)].map((m) => [m[1], m[2]]);
        for (const [n, to] of found) if (to) entry(n, to);
        // The project is a plugin of pytest's itself.
        if (/pytest11/.test(toml ? head : key)) set.push({ dir: "", plugins: found.map(([, to]) => to?.split(":")[0]).filter(Boolean) });
      }
    }
    const own = all.get("tool.pytest.ini_options") ?? all.get("tool.pytest") ?? all.get("tool:pytest") ?? all.get("pytest");
    const django = [...text.matchAll(/DJANGO_SETTINGS_MODULE["']?\s*[=:]\s*["']?([\w.]+)|--ds[= ]([\w.]+)/g)].map((m) => ({ name: m[1] ?? m[2], at: path, dir }));
    if (!own) {
      if (django.length) set.push({ dir, django });
      continue;
    }
    // `addopts = -o python_files=check_*.py` sets it, too.
    const over = (key) => [...(own.get("addopts") ?? "").matchAll(new RegExp(`(?:-o|--override-ini)[\\s"',=]{0,20}${key}\\s?=\\s?([^"'\\n\\]]{1,300})`, "g"))].flatMap((m) => m[1].split(/\s+/)).filter((w) => w && !w.startsWith("-"));
    const get = (key) => [...listed(own.get(key), toml), ...(key.startsWith("python_") ? over(key) : [])];
    for (const p of get("pythonpath")) roots.add(join(dir, p));
    const options = get("addopts");
    const plugins = options.flatMap((o, i) => (options[i - 1] === "-p" ? [o] : /^-p\w/.test(o) ? [o.slice(2)] : [])).filter((p) => !p.startsWith("no:"));
    set.push({ dir, plugins, django, fixtures: get("usefixtures"), files: get("python_files"), functions: get("python_functions"), classes: get("python_classes"), doctest: options.some((o) => /^--doctest-(modules|glob)/.test(o)) });
  }
  const known = new Map();
  const over = (path) => set.filter((s) => !s.dir || path.startsWith(`${s.dir}/`));
  /** How pytest is set up for the tests in this file. */
  const tests = (path) => {
    const dir = dirOf(path);
    if (!known.has(dir)) {
      const all = over(path);
      const every = (key) => all.flatMap((s) => s[key] ?? []);
      known.set(dir, { plugins: every("plugins"), django: every("django"), fixtures: every("fixtures"), files: every("files"), functions: every("functions"), classes: every("classes"), doctest: all.some((s) => s.doctest) });
    }
    return known.get(dir);
  };
  /** The folder of the project a file is in. */
  const home = (path) => {
    for (let dir = dirOf(path); dir; dir = dirOf(dir)) if (homes.has(dir)) return dir;
    return "";
  };
  return { roots: [...roots], scripts, tests, plugins: (path) => tests(path).plugins, home };
}
