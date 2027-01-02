/**
 * NestJS (ODIN-1169): the endpoints its decorators declare, and what the program that starts it adds to every one of them. Read from the
 * words of the code, never run. A part of a path that is no plain text (a constant, a template with a value) is ":unknown", so the
 * endpoint is there and says so. Standard library only.
 */
import { brackets, tokens } from "./lex.mjs";

const VERBS = { Get: "GET", Post: "POST", Put: "PUT", Patch: "PATCH", Delete: "DELETE", Head: "HEAD", Options: "OPTIONS", All: "ALL", Sse: "GET" };
/** Decorators that ask who calls, and those that say anybody may. */
const ASKS = /^(UseGuards|Auth\w*|Roles?|Permissions?|Require\w*)$/;
const OPEN = /^(Public|IsPublic|SkipAuth|NoAuth|AllowAnonymous)$/;
const UNKNOWN = ":unknown";

const is = (t, v) => t?.t === "p" && t.v === v;
const join = (...parts) => `/${parts.flatMap((p) => String(p ?? "").split("/")).filter(Boolean).join("/")}`;

/** The code as a reader of it: its tokens, and where each bracket closes. */
function open(text) {
  const { tokens: toks } = tokens(text, "js");
  return { toks, to: brackets(toks) };
}

/** Where the arguments of a call stand, each as [from, till): `at` is its opening bracket. */
function args({ toks, to }, at) {
  const end = to.get(at) ?? toks.length;
  const out = [];
  let from = at + 1;
  for (let i = at + 1; i <= end; i++) {
    if (i === end || is(toks[i], ",")) {
      if (i > from) out.push([from, i]);
      from = i + 1;
    } else if (to.has(i)) i = to.get(i);
  }
  return out;
}

/** The plain texts a value stands for: 'x', `x`, ['x', 'y']; UNKNOWN for anything else. */
function texts(code, [from, till]) {
  const { toks, to } = code;
  if (is(toks[from], "[") && to.get(from) === till - 1) return args(code, from).flatMap((a) => texts(code, a));
  // Nest's own word for "in no version".
  if (till - from === 1 && toks[from].v === "VERSION_NEUTRAL") return [""];
  return till - from === 1 && toks[from].t === "str" && !toks[from].v.includes("${") ? [toks[from].v] : [UNKNOWN];
}

/** The value of `name` in an object literal, as [from, till); undefined where it has none. */
function field(code, [from], name) {
  if (!is(code.toks[from], "{")) return undefined;
  const a = args(code, from).find(([f]) => code.toks[f].v === name && is(code.toks[f + 1], ":"));
  return a && [a[0] + 2, a[1]];
}

/**
 * What the program adds to every endpoint: { prefix, except, version, guarded }, or null for a file that starts none. `except` are the
 * paths left without the prefix; `version` is { by, prefix } where it stands in the path, `by` the ones it has by default.
 */
export function nestSettings(text) {
  // One started without a server (`createApplicationContext`, a microservice) answers no path.
  if (!/\bNestFactory\s*\.\s*create\s*[<(]/.test(text)) return null;
  const code = open(text);
  const { toks } = code;
  const out = { prefix: "", except: [], version: null, guarded: false };
  toks.forEach((t, i) => {
    if (t.t !== "id" || !is(toks[i + 1], "(")) return;
    const given = args(code, i + 1);
    if (t.v === "useGlobalGuards") out.guarded ||= asks(code, given);
    else if (t.v === "setGlobalPrefix" && given[0]) {
      out.prefix = texts(code, given[0])[0] ?? "";
      const left = given[1] && field(code, given[1], "exclude");
      if (left && is(toks[left[0]], "[")) out.except = args(code, left[0]).flatMap((a) => texts(code, field(code, a, "path") ?? a));
    } else if (t.v === "enableVersioning") {
      const type = given[0] && field(code, given[0], "type");
      // By a header or a media type it is not in the path.
      if (type && !toks.slice(...type).some((k) => k.v === "URI")) return;
      const by = given[0] && field(code, given[0], "defaultVersion");
      const prefix = given[0] && field(code, given[0], "prefix");
      out.version = { by: by ? texts(code, by) : [], prefix: prefix ? (toks[prefix[0]].v === "false" ? "" : texts(code, prefix)[0]) : "v" };
    }
  });
  return out;
}

/** Whether guards ask who calls: one that only counts the calls does not. */
const asks = ({ toks }, given) =>
  given.some(([from, till]) => {
    const names = toks.slice(from, till).filter((t) => t.t === "id" && t.v !== "new").map((t) => t.v);
    const classes = names.filter((n) => /^[A-Z]/.test(n));
    return classes.length ? classes.some((n) => !/Throttl|RateLimit/.test(n)) : names.length > 0;
  });

/** The decorators that stand from `i` on, and the place behind them. */
function decorators(code, i) {
  const { toks, to } = code;
  const list = [];
  while (is(toks[i], "@") && toks[i + 1]?.t === "id") {
    const call = is(toks[i + 2], "(");
    list.push({ name: toks[i + 1].v, at: toks[i].at, given: call ? args(code, i + 2) : [] });
    i = call ? (to.get(i + 2) ?? toks.length) + 1 : i + 2;
  }
  return { list, next: i };
}

const versionsIn = (code, list) => list.filter((d) => d.name === "Version" && d.given[0]).flatMap((d) => texts(code, d.given[0]));

/** The endpoints of one file: [{ method, path, at, auth }]. `auth`: a guard stands before it, and nothing says it is open. */
export function nestEndpoints(text, settings) {
  if (!/@Controller\b/.test(text)) return [];
  const code = open(text);
  const { toks, to } = code;
  const set = settings ?? { prefix: "", except: [], version: null, guarded: false };
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    if (!is(toks[i], "@")) continue;
    const { list, next } = decorators(code, i);
    i = Math.max(i, next - 1);
    const controller = list.find((d) => d.name === "Controller");
    if (!controller) continue;
    let body = next;
    // `export class X extends Y({ ... }) {`: what it extends may have brackets of its own.
    while (body < toks.length && !is(toks[body], "{")) body = (to.get(body) ?? body) + 1;
    const end = to.get(body) ?? toks.length;
    const said = controller.given[0];
    const object = said && is(toks[said[0]], "{");
    const at = object ? field(code, said, "path") : said;
    const bases = at ? texts(code, at) : [""];
    const version = object && field(code, said, "version");
    const own = [...versionsIn(code, list), ...(version ? texts(code, version) : [])];
    const guards = (d) => ASKS.test(d.name) && (d.name !== "UseGuards" || asks(code, d.given));
    const guarded = set.guarded || list.some(guards);
    for (let k = body + 1; k < end; k++) {
      if (!is(toks[k], "@")) {
        if (to.has(k)) k = to.get(k);
        continue;
      }
      const member = decorators(code, k);
      k = Math.max(k, member.next - 1);
      const its = versionsIn(code, member.list);
      const named = its.length ? its : own.length ? own : (set.version?.by ?? []);
      const versions = set.version && named.length ? named.map((v) => (v === UNKNOWN || !v ? v : `${set.version.prefix}${v}`)) : [""];
      const auth = (guarded || member.list.some(guards)) && ![...list, ...member.list].some((d) => OPEN.test(d.name));
      for (const d of member.list.filter((d) => Object.hasOwn(VERBS, d.name)))
        for (const base of bases)
          for (const path of d.given[0] ? texts(code, d.given[0]) : [""]) {
            const plain = join(base, path);
            const prefix = set.except.some((e) => join(e) === plain) ? "" : set.prefix;
            for (const v of versions) out.push({ method: VERBS[d.name], path: join(prefix, v, plain), at: d.at, auth });
          }
    }
    i = end;
  }
  return out;
}
