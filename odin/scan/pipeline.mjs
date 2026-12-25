/**
 * What a repository's pipeline files say each job does (ODIN-1042, CM-09), reduced on this machine: a job's name, stage, what kind of
 * work it is, the environment it deploys to, whether it can stop the pipeline and which paths it runs for. A job's commands are read to
 * tell its kind and are never sent, nor are variables. GitLab CI, GitHub Actions and AWS CodeBuild build specifications. Standard library only; nothing is run.
 */
import { listFiles, readFact } from "./files.mjs";
import { holdsSecret } from "./health.mjs";

/** The most jobs one repository sends. */
export const MAX_JOBS = 200;

/** The part of YAML a CI file is written in: maps and lists by indentation, block and flow scalars. Anything else is left as text. */
export function yaml(text) {
  const lines = [];
  const raw = String(text).split(/\r?\n/);
  for (let i = 0; i < raw.length; i++) {
    const l = raw[i];
    if (!l.trim() || l.trim().startsWith("#") || l.trim() === "---") continue;
    const indent = l.length - l.trimStart().length;
    let body = l.trim();
    // A block scalar (`script: |`) is one value: its lines, joined.
    if (/(^|:\s+|-\s+)[|>][+-]?\d*$/.test(body)) {
      const held = [];
      while (i + 1 < raw.length && (!raw[i + 1].trim() || raw[i + 1].length - raw[i + 1].trimStart().length > indent)) held.push(raw[++i].trim());
      body = `${body.replace(/[|>][+-]?\d*$/, "")}${JSON.stringify(held.join("\n"))}`;
    }
    lines.push({ indent, body });
  }
  let at = 0;
  const scalar = (s) => {
    const v = s.replace(/\s+#.*$/, "").trim();
    if (v.startsWith("[") && v.endsWith("]")) return v.slice(1, -1).split(",").map((x) => scalar(x)).filter((x) => x !== "");
    if (v.startsWith("{")) return v;
    if (/^".*"$/.test(v)) {
      try {
        return JSON.parse(v);
      } catch {
        return v.slice(1, -1);
      }
    }
    return v.replace(/^'(.*)'$/, "$1");
  };
  const KEY = /^("[^"]*"|'[^']*'|[^\s:'"][^:]*?|<<)\s*:(\s+(.*))?$/;
  const block = (indent) => {
    if (lines[at]?.body.startsWith("-")) {
      const out = [];
      while (lines[at] && lines[at].indent === indent && /^-(\s|$)/.test(lines[at].body)) {
        const rest = lines[at].body.slice(1).trim();
        if (!rest) {
          at += 1;
          out.push(lines[at] && lines[at].indent > indent ? block(lines[at].indent) : null);
        } else if (KEY.test(rest)) {
          lines[at] = { indent: indent + 2, body: rest };
          out.push(block(indent + 2));
        } else {
          out.push(scalar(rest));
          at += 1;
        }
      }
      return out;
    }
    const out = {};
    while (lines[at] && lines[at].indent === indent) {
      const m = lines[at].body.match(KEY);
      if (!m) {
        at += 1;
        continue;
      }
      const key = String(scalar(m[1]));
      at += 1;
      if (m[3] !== undefined && m[3] !== "" && !/^&\S+$/.test(m[3])) out[key] = scalar(m[3]);
      else if (lines[at] && (lines[at].indent > indent || (lines[at].indent === indent && /^-(\s|$)/.test(lines[at].body)))) out[key] = block(lines[at].indent);
      else out[key] = null;
    }
    // A line indented where nothing opens a block belongs to the value before it.
    while (lines[at] && lines[at].indent > indent) at += 1;
    return out;
  };
  return lines.length ? block(lines[0].indent) : {};
}

const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const flat = (v) => list(v).flatMap((x) => (Array.isArray(x) ? flat(x) : typeof x === "string" ? [x] : []));

/** The kinds of work a job does, told from its name, stage and commands. */
export function kindsOf(words) {
  const s = words.toLowerCase();
  return [
    ["test", /\b(test|tests|spec|e2e|vitest|jest|pytest|playwright|cargo (t|test|nextest)|go test)\b/],
    ["lint", /\b(lint|clippy|eslint|typecheck|tsc|fmt|format|audit|scan|semgrep)\b/],
    ["build", /\b(build|compile|cargo b|docker build|package)\b/],
    ["deploy", /(?<![\w./-])(deploy|release|publish|rollout|helm upgrade|kubectl apply|wrangler|vercel)(?![\w./-])/],
    ["rollback", /\b(roll[- ]?back|rollout undo|helm rollback|revert[- ]release)\b/],
  ]
    .filter(([, re]) => re.test(s))
    .map(([k]) => k);
}

const clean = (s) => (s && !holdsSecret(String(s)) ? String(s).slice(0, 120) : undefined);

const job = (file, name, more) => ({ file, name: clean(name) ?? "(job)", ...more });

function gitlab(file, doc) {
  const reserved = new Set(["stages", "variables", "include", "default", "workflow", "image", "services", "cache", "before_script", "after_script"]);
  const base = (j, seen = new Set()) => {
    let out = {};
    for (const p of flat(j.extends)) if (doc[p] && !seen.has(p)) out = { ...out, ...base(doc[p], seen.add(p)) };
    return { ...out, ...j };
  };
  return Object.entries(doc)
    .filter(([name, j]) => !reserved.has(name) && !name.startsWith(".") && j && typeof j === "object" && !Array.isArray(j))
    .map(([name, own]) => [name, base(own)])
    .filter(([, j]) => j.script || j.trigger || j.stage)
    .map(([name, j]) => {
      const rules = list(j.rules).filter((r) => r && typeof r === "object");
      const paths = [...flat(j.only?.changes), ...rules.flatMap((r) => flat(r.changes?.paths ?? r.changes))];
      const env = typeof j.environment === "string" ? j.environment : j.environment?.name;
      const manual = j.when === "manual" || (rules.length > 0 && rules.every((r) => r.when === "manual" || r.when === "never"));
      return job(file, name, {
        stage: clean(j.stage),
        kinds: kindsOf([name, j.stage ?? "", ...flat(j.script), env ? "deploy" : ""].join(" ")),
        environment: clean(env),
        manual,
        may_fail: String(j.allow_failure) === "true",
        paths: paths.slice(0, 40).map((p) => p.slice(0, 200)),
      });
    });
}

function github(file, doc) {
  const on = doc.on ?? doc.true ?? {};
  const events = typeof on === "string" || Array.isArray(on) ? {} : on;
  const paths = ["push", "pull_request"].flatMap((e) => flat(events[e]?.paths));
  return Object.entries(doc.jobs ?? {})
    .filter(([, j]) => j && typeof j === "object")
    .map(([id, j]) => {
      const env = typeof j.environment === "string" ? j.environment : j.environment?.name;
      const steps = list(j.steps).flatMap((s) => [s?.name, s?.run, s?.uses]).filter(Boolean);
      return job(file, j.name ?? id, {
        stage: clean(doc.name),
        kinds: kindsOf([id, j.name ?? "", ...steps, env ? "deploy" : ""].join(" ")),
        environment: clean(env),
        // A workflow only a person starts.
        manual: (typeof on === "string" ? on : Object.keys(events).length ? Object.keys(events).join(" ") : flat(on).join(" ")) === "workflow_dispatch",
        may_fail: String(j["continue-on-error"]) === "true",
        paths: paths.slice(0, 40).map((p) => p.slice(0, 200)),
      });
    });
}

/** A CodeBuild build specification is one job; what starts it is set in AWS, so its paths and environment are not told. */
function codebuild(file, doc) {
  if (!doc.phases) return [];
  const commands = Object.values(doc.phases).flatMap((p) => flat(p?.commands));
  return [job(file, file.split("/").pop(), { kinds: kindsOf([file, ...commands].join(" ")), manual: false, may_fail: false, paths: [] })];
}

/** The jobs of one repository's pipeline files; `files` names the pipeline files read, so "no job" differs from "no file". */
export function pipelineOf(repo, { list: ls = listFiles, read = readFact } = {}) {
  const files = ls(repo).filter((p) => p === ".gitlab-ci.yml" || /^\.gitlab\/.*ci.*\.ya?ml$/.test(p) || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p) || /(^|\/)buildspec[\w.-]*\.ya?ml$/.test(p));
  const jobs = [];
  for (const file of files) {
    const text = read(repo, file)?.text;
    if (!text) continue;
    try {
      const doc = yaml(text);
      const reader = file.startsWith(".github/") ? github : /(^|\/)buildspec[^/]*$/.test(file) ? codebuild : gitlab;
      jobs.push(...reader(file, doc));
    } catch {
      // A file that cannot be followed is named, with no jobs.
    }
  }
  return { files, jobs: jobs.slice(0, MAX_JOBS) };
}
