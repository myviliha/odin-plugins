/**
 * What a check found, one entry an error (ODIN-1150): { file, line, message, rule, fix }, where the tool itself says how to put it right.
 * `fix.sure` is true only where the tool says that its change keeps the meaning; anything else is a suggestion somebody has to look at.
 * ODIN adds nothing of its own and changes no file. Each tool is one entry of TOOLS: what is added to its command so that it can be read,
 * and how its output is read. Pure functions; nothing is run. Standard library only.
 */
import { posix } from "node:path";

/** A lint script that only reads: eslint, folders, and flags that write nothing. Any other flag, or a second command, is left alone. */
export const LINT = /^eslint(?:\s+(?:--quiet|--max-warnings(?:=|\s+)\d+|--ext(?:=|\s+)[\w.,]+|(?!-)[\w./-]+))*\s*$/;
const MAX_TEXT = 300;

const plain = (text) => text.replace(/\u001b\[[0-9;]*m/g, "");
const short = (text) => {
  const one = String(text ?? "").replace(/\s+/g, " ").trim();
  return one.length > MAX_TEXT ? `${one.slice(0, MAX_TEXT)}...` : one;
};
const fix = (what, sure) => (short(what) ? { fix: { what: short(what), sure } } : {});
const read = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
/** A list in JSON between what a package manager prints: on one line, or up to a line that is its last bracket. */
const list = (text, begins) => {
  const from = text.search(begins);
  if (from < 0) return undefined;
  const rest = text.slice(from);
  return read(rest) ?? read(rest.split("\n", 1)[0]) ?? read(rest.slice(0, rest.search(/^\]/m) + 1));
};

/** Rust's compiler, a line of JSON for each message; its own text stands inside, for the log. */
function cargo(out) {
  const all = [];
  const said = [];
  for (const line of out.split("\n")) {
    const m = line.startsWith("{") ? read(line) : undefined;
    if (m?.reason !== "compiler-message" || !m.message) continue;
    if (m.message.rendered) said.push(plain(m.message.rendered));
    if (m.message.level !== "error") continue;
    const at = m.message.spans?.find((s) => s.is_primary) ?? m.message.spans?.[0];
    // "aborting due to 2 previous errors" stands nowhere.
    if (!at) continue;
    const helps = [m.message, ...(m.message.children ?? [])].flatMap((c) => {
      const parts = (c.spans ?? []).filter((s) => typeof s.suggested_replacement === "string");
      // One in several places is told by what it does: a part of it alone would be wrong.
      return parts.length ? [{ what: parts.length > 1 ? c.message : `${c.message}: ${parts[0].suggested_replacement}`, sure: parts.every((s) => s.suggestion_applicability === "MachineApplicable") }] : [];
    });
    const best = helps.find((h) => h.sure) ?? helps[0];
    all.push({ file: at.file_name, line: at.line_start, message: short(m.message.message), ...(m.message.code?.code ? { rule: m.message.code.code } : {}), ...(best ? fix(best.what, best.sure) : {}) });
  }
  return { all, text: said.join("\n") };
}

const ruff = (out) => {
  const all = list(out, /^\[\s*(\{|\])/m);
  if (!Array.isArray(all)) return null;
  return { all: all.map((m) => ({ file: m.filename, line: m.location?.row, message: short(m.message), ...(m.code ? { rule: m.code } : {}), ...(m.fix ? fix(m.fix.message ?? "ruff has a fix", m.fix.applicability === "safe") : {}) })) };
};

const eslint = (out) => {
  const files = list(out, /^\[(\{"filePath"|\]\s*$)/m);
  if (!Array.isArray(files)) return null;
  const all = files.flatMap((f) => (f.messages ?? []).map((m) => ({ ...m, file: f.filePath })));
  // Only warnings: too many of them is what failed.
  const errors = all.some((m) => m.severity === 2) ? all.filter((m) => m.severity === 2) : all;
  return {
    all: errors.map((m) => ({
      file: m.file,
      line: m.line,
      message: short(m.message),
      ...(m.ruleId ? { rule: m.ruleId } : {}),
      ...(m.fix ? fix(m.fix.text?.trim() ? `write ${m.fix.text}` : "take it out", true) : m.suggestions?.[0] ? fix(m.suggestions[0].desc, false) : {}),
    })),
  };
};

/** `Did you mean 'total'?` of a compiler, and `maybe "total"?` of mypy: a guess of theirs. */
const meant = (message) => {
  const name = message.match(/\b(?:Did you mean|maybe)\s+(?:to (?:use|write)\s+)?["'`]([^"'`]{1,100})["'`]/i)?.[1];
  return name ? fix(`write ${name}`, false) : {};
};
/** The forms a line of plain text has: TypeScript's two, mypy's, and Go's. */
const LINES = [
  /^(?<file>[^\s(][^(\n]{0,300})\((?<line>\d+),\d+\): error (?<rule>TS\d+): (?<message>.*)$/,
  /^(?<file>\S[^:\n]{0,300}):(?<line>\d+):\d+ - error (?<rule>TS\d+): (?<message>.*)$/,
  /^(?<file>\S[^:\n]{0,300}):(?<line>\d+)(?::\d+)?: error: (?<message>.*?)(?:\s+\[(?<rule>[\w-]+)\])?$/,
  /^(?:vet: )?(?<file>\S[^:\n]{0,300}\.go):(?<line>\d+)(?::\d+)?: (?<message>.*)$/,
];
/** Errors in plain text, one a line, and eslint's own form, where the file stands above its errors. */
function lines(text) {
  const all = [];
  let file = null;
  for (const raw of plain(text).split("\n")) {
    const line = raw.trimEnd();
    if (line.length > 2000) continue;
    const m = LINES.map((re) => line.match(re)?.groups).find(Boolean);
    if (m) {
      all.push({ file: m.file.trim(), line: Number(m.line), message: short(m.message), ...(m.rule ? { rule: m.rule } : {}), ...meant(m.message) });
      continue;
    }
    if (/^(\/|[A-Za-z]:\\)\S.*\.\w+$/.test(line)) file = line;
    else if (!line) file = null;
    const e = file && line.match(/^\s+(\d+):\d+\s+error\s+(.*?)(?:\s{2,}(\S+))?$/);
    if (e) all.push({ file, line: Number(e[1]), message: short(e[2]), ...(e[3] ? { rule: e[3] } : {}) });
  }
  return { all };
}

/** By what a command begins with: `add` stands behind it, or behind the tool where `inside`; `lint`: the script is eslint and nothing else. */
const TOOLS = [
  { begins: /^cargo check\b/, add: "--message-format=json", inside: true, read: cargo },
  { begins: /^ruff check\b/, add: "--output-format=json", inside: true, read: ruff },
  { begins: /^npx (vue-)?tsc\b/, add: "--pretty false", inside: true, read: lines },
  { begins: /^npm run lint$/, lint: true, add: "-- --format json", read: eslint },
  { begins: /^(pnpm|yarn|bun) run lint$/, lint: true, add: "--format json", read: eslint },
];
const parted = (line) => line.match(/^(\(cd (?:'[^']*'|\\'|[^\s'\\])+ && )(.*)\)$/s) ?? [null, "", line];

/**
 * How a check is asked so that its answer can be read: { line, read }. `script`: the text of the script `lint` of its package. A command
 * no entry knows is asked as it is, and its text is read for the forms of the usual tools.
 */
export function asked(line, script = "") {
  const [, before, own] = parted(line);
  const tool = TOOLS.find((t) => t.begins.test(own) && (!t.lint || LINT.test(script)));
  if (!tool) return { line, read: lines };
  const said = tool.inside ? own.replace(tool.begins, (m) => `${m} ${tool.add}`) : `${own} ${tool.add}`;
  return { line: before ? `${before}${said})` : said, read: tool.read };
}

/**
 * The errors of an output, each once and with its file as the repository names it: { problems, text }. `text` is what a person would have
 * been shown, where the output itself is no text for one. `own(path)` turns a path of the output, from `dir`, into the repository's.
 */
export function problemsOf(reader, { out, text }, { dir = "", own = (p) => p } = {}) {
  const found = (reader === lines ? reader(text) : reader(out)) ?? lines(text);
  const seen = new Map();
  for (const p of found.all) {
    if (typeof p.file !== "string" || !p.file) continue;
    const file = posix.isAbsolute(p.file) || /^[A-Za-z]:/.test(p.file) ? own(p.file) || p.file : posix.join(dir, p.file.replaceAll("\\", "/"));
    const one = { ...p, file };
    seen.set(`${file}\0${p.line}\0${p.message}`, one);
  }
  return { problems: [...seen.values()], ...(found.text ? { text: found.text } : {}) };
}

/** For a person: each error where it stands, with the tool's own fix. */
export function said(problems, most) {
  const out = problems.slice(0, most).flatMap((p) => [`${p.file}${p.line ? `:${p.line}` : ""}: ${p.message}${p.rule ? ` (${p.rule})` : ""}`, ...(p.fix ? [`  ${p.fix.sure ? "fix, sure" : "fix, only suggested"}: ${p.fix.what}`] : [])]);
  return problems.length > most ? [...out, `and ${problems.length - most} more`] : out;
}
