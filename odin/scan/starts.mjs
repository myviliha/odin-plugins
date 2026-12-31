/**
 * The programs and workers a JavaScript or TypeScript file starts, and whether the code says which (ODIN-1154). `fork(join(dir, name))` says
 * nothing: whoever writes that reaches what cannot be told, and is always picked. What is written is followed: `npm run build`, `npx cart`,
 * `node .`, and the folder a program is started in. Pure functions over tokens; nothing is run. Standard library only.
 */
import { posix } from "node:path";

/** The longest command line that is read; one that is longer cannot be told. */
export const LONGEST_LINE = 500;
/** How far a name is followed through the constants of its file, and how many values one may be given. */
const DEEPEST = 6;
const MOST_VALUES = 50;

/** What starts something, by what its first argument is: a whole line, a program with its arguments behind it, or a module. */
const LINE = /^(exec|execSync|execaCommand|execaCommandSync)$/;
const PROGRAM = /^(spawn|spawnSync|execFile|execFileSync|execa|execaSync)$/;
const MODULE = /^(fork|execaNode)$/;
const isStarter = (name) => LINE.test(name) || PROGRAM.test(name) || MODULE.test(name);
const CORE = /^(node:)?child_process$/;
/** Packages that start programs, by what they give (`""`: the package itself) and what of `child_process` that is called like. */
const PACKAGES = {
  execa: { "": "execa", sync: "execaSync", command: "execaCommand", commandSync: "execaCommandSync", node: "execaNode" },
  "cross-spawn": { "": "spawn", spawn: "spawn", sync: "spawnSync" },
  "nano-spawn": { "": "spawn" },
  tinyexec: { x: "spawn", exec: "spawn", xSync: "spawnSync" },
  shelljs: { exec: "exec" },
};
const FROM = /^(node:)?child_process$|^(execa|cross-spawn|nano-spawn|tinyexec|tinyspawn|shelljs|zx(\/globals)?|node-pty|foreground-child|spawndamnit|child-process-promise|promisify-child-process|cross-spawn-promise|concurrently|npm-run-all2?|@npmcli\/run-script|@actions\/exec)$/;
/** Whether a text a file takes in names one that starts programs, or runs code of its own beside this. */
export const startsPrograms = (spec) => FROM.test(spec) || /^(node:)?(worker_threads|cluster)$|^bun$/.test(spec);
/** What a name of such a package is called like; "?" where that is not known, null where it starts nothing. */
const meaning = (pack, name) => PACKAGES[pack]?.[name] ?? (pack === "execa" && isStarter(name) ? name : pack === "shelljs" || /^[A-Z]/.test(name) ? null : "?");
/** Calls a starter is given to without being run. */
const ONLY_NAMED = /^(mocked|expect|isMockFunction|spyOn)$/;

const RUNS_FILES = /^(node|nodejs|tsx|ts-node|ts-node-esm|babel-node|jiti|bun|deno|python|python3)$/;
const MANAGER = /^(npm|pnpm|yarn|bun)$/;
const FETCHES = /^(npx|bunx|pnpx)$/;
/** Scripts a package manager starts without `run`. */
const LIFECYCLE = /^(start|stop|test|t|tst|restart)$/;
/** Options of those that take a word of their own behind them, and those that take code. */
const WITH_VALUE = /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--env-file|--env-file-if-exists|--tsconfig|--project|-P|--title|--stack-size|--input-type|--inspect-port|--watch-path|--test-(reporter|reporter-destination|concurrency|name-pattern|skip-pattern|shard|timeout|isolation|coverage-(include|exclude|lines|branches|functions)))$/;
/** Commands of Node and tsx that stand before the file. */
const FIRST = /^(watch|inspect|debug)$/;
const WITH_CODE = /^(-e|--eval|-p|--print|-pe|-c|-m)$/;
/** Scripts of a shell: they can start anything, and are not read. */
const SHELL = /\.(sh|bash|zsh|ksh|fish|ps1|bat|cmd)$/i;
/**
 * Programs that run nothing of the repository, whatever they are given. The list says what is safe, not what is dangerous: whoever starts
 * any other program is always picked.
 */
const HARMLESS = new Set(
  ("git gh glab ls dir cat type echo printf pwd cd cp copy mv move rm del rmdir mkdir touch chmod chown ln mktemp rimraf del-cli mkdirp which where whereis uname hostname whoami id ps kill pkill killall " +
    "lsof netstat ss sleep true false test [ exit export unset set clear cls date head tail grep rg sed sort uniq wc tr cut diff cmp tee df du stat file basename dirname realpath readlink tar zip unzip " +
    "gzip gunzip bzip2 xz curl wget ping dig nslookup host openssl ssh-keygen gpg shasum sha256sum md5 md5sum base64 jq open xdg-open pbcopy pbpaste xclip say notify-send tput stty tasklist taskkill wmic " +
    "sw_vers sysctl ffmpeg ffprobe convert magick identify pdftotext pg_dump pg_restore pg_isready createdb dropdb mysqldump redis-cli").split(" "),
);
/** Whether a program is one of them, by its name or its path. */
export const harmless = (name) => HARMLESS.has(posix.basename(name.replaceAll("\\", "/")).replace(/\.exe$/, ""));
/** Commands of git that run nothing of the repository. The list says what is safe: any other can run something. */
const GIT_SAFE = new Set(
  ("init clone add commit status log diff show rev-parse rev-list branch checkout switch restore reset tag fetch pull push remote merge merge-base cherry-pick revert stash clean rm mv ls-files ls-tree " +
    "ls-remote cat-file hash-object write-tree commit-tree update-ref symbolic-ref show-ref for-each-ref describe name-rev blame grep shortlog config worktree apply format-patch diff-tree diff-index diff-files " +
    "archive bundle gc prune fsck reflog notes read-tree update-index check-ignore check-attr count-objects pack-refs sparse-checkout version help rebase submodule").split(" "),
);
/** Settings of git that name no program; any other can. */
const GIT_SETS = /^(user\.(name|email)|(commit|tag|push)\.gpgsign|init\.defaultbranch|core\.(autocrlf|safecrlf|eol|quotepath|longpaths|filemode|ignorecase|symlinks|bare|worktree|abbrev|precomposeunicode)|(advice|color|column|branch|status|log)\.[^=]+|remote\.[^=]+\.(url|fetch|pushurl)|push\.(default|autosetupremote)|pull\.(ff|rebase)|merge\.(ff|conflictstyle)|fetch\.prune|gc\.auto|protocol\.(file\.)?allow|safe\.directory|receive\.denycurrentbranch|diff\.(renames|noprefix)|rerere\.enabled)(=|$)/i;
/** Options before the command that run nothing: those that stand alone, and those with a word behind them. */
const GIT_ALONE = /^(--no-pager|-P|--bare|--no-optional-locks|--no-replace-objects|--literal-pathspecs|--version|-v|--help|-h|--(git-dir|work-tree|namespace)=.*)$/;
const GIT_PLACE = /^(-C|--git-dir|--work-tree|--namespace)$/;
/** Options and addresses with which a safe command runs something after all. */
const GIT_OPTION = /^--(exec|upload-pack|receive-pack|ext-diff|textconv|open-files-in-pager|template|interactive|config)(=|$)|^ext::/;
/** What git takes from its surroundings and runs. */
export const GIT_ENV = /\bGIT_(EDITOR|SEQUENCE_EDITOR|PAGER|SSH|SSH_COMMAND|ASKPASS|PROXY_COMMAND|EXTERNAL_DIFF|TEMPLATE_DIR|EXEC_PATH|CONFIG_(COUNT|KEY|PARAMETERS))/;
/** Words in a file with which git runs something, whoever they are handed to. */
export const GIT_SAYS = new RegExp(
  "\\bbisect\\b|\\bsubmodule\\b[\\s\\S]{0,120}\\bforeach\\b|\\bhook\\b\\W{1,8}run\\b|\\brebase\\b[\\s\\S]{0,120}[\"'\\s](-x|-i|--interactive)\\b|filter-branch|difftool|mergetool|--exec\\b|--(upload|receive)-pack|--ext-diff|--open-files-in-pager|\\bext::|" +
    "\\b(core\\.([hH]ooks[pP]ath|[sS]sh[cC]ommand|[eE]ditor|[pP]ager|[fF][sS][mM]onitor|[aA]sk[pP]ass|[gG]it[pP]roxy)|alias\\.\\w|sequence\\.editor|credential\\.helper|gpg\\.(\\w+\\.)?program|include\\.path|init\\.template[dD]ir|(diff|merge|filter|difftool)\\.[\\w.-]+\\.(cmd|command|textconv|driver|clean|smudge|process))",
);
/** Whether a file of the repository says such words: then a git whose words are worked out can run anything. */
const canRun = new WeakMap();
export function gitCanRun(files) {
  if (!canRun.has(files)) canRun.set(files, [...files.values()].some((f) => f.git || f.gitEnv));
  return canRun.get(files);
}
/** Whether git, given these words, can run something of the repository: "?" where a word is worked out, and no other says so. */
export function gitRuns(words) {
  const at = (i) => words[i]?.v ?? words[i]?.lead ?? "";
  let open = false;
  let k = 0;
  for (; k < words.length; k++) {
    const w = at(k);
    if (!w) open = true;
    else if (GIT_PLACE.test(w)) k += 1;
    else if (w === "-c") {
      k += 1;
      if (at(k) && !GIT_SETS.test(at(k))) return true;
      open ||= !at(k);
    } else if (!w.startsWith("-")) break;
    else if (!GIT_ALONE.test(w)) return true;
  }
  const name = at(k);
  if (name && !open && !GIT_SAFE.has(name)) return true;
  const rest = words.slice(k + 1).map((_, i) => at(k + 1 + i));
  open ||= rest.includes("");
  const plain = rest.filter((w) => !w.startsWith("-"));
  const reads = rest.some((w) => /^(--get.*|--list|-l|--unset.*|--show-.*|get|list|unset)$/.test(w));
  if (
    rest.some((w) => GIT_OPTION.test(w)) ||
    (name === "rebase" && rest.some((w) => /^-[xi]/.test(w))) ||
    (name === "submodule" && rest.includes("foreach")) ||
    (name === "grep" && rest.some((w) => /^-O/.test(w))) ||
    (name === "clone" && rest.some((w, i) => w === "-u" || (rest[i - 1] === "-c" && w && !GIT_SETS.test(w)))) ||
    (name === "config" && !reads && plain.length > 1 && plain.some((w) => /^[a-z][\w-]*\.\S*\w$/i.test(w) && !GIT_SETS.test(w)))
  )
    return true;
  return open && "?";
}
/** What npm does without running a script of the package. */
const ONLY_SAYS = /^(view|info|show|ls|list|ll|la|config|get|root|prefix|bin|whoami|outdated|help|search|ping|explain|why|audit|dist-tag|owner|team|token|login|logout)$/;
/** What stands before a command and changes only how it is run. */
const BEFORE = /^(env|cross-env|cross-env-shell|sudo|time|nice|exec|command)$/;
const ELSEWHERE = /^(-w|--workspace|--filter|-F|-C|--dir|--prefix|--cwd)$/;
const ELSEWHERE_TOO = /^(-r|-ws|--recursive|--workspaces)$|^--(workspace|filter|prefix|dir|cwd)=/;

/** A command line as a shell reads it: its commands, each a list of words. What stands in quotes is one word. */
export function shellWords(text) {
  const out = [[]];
  let word = null;
  const done = () => {
    if (word !== null) out.at(-1).push(word);
    word = null;
  };
  const inner = [];
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (c === "\\" && /["'\\\s$`]/.test(text[k + 1] ?? "")) word = (word ?? "") + text[++k];
    else if (c === '"' || c === "'") {
      let end = k + 1;
      while (end < text.length && text[end] !== c) end += c === '"' && text[end] === "\\" ? 2 : 1;
      if (end >= text.length) {
        done();
        continue;
      }
      const said = text.slice(k + 1, end);
      word = (word ?? "") + (c === '"' ? said.replace(/\\(["\\$`])/g, "$1") : said);
      // `"$(npm run build)"`
      if (c === '"') inner.push(...said.split(/\$\(|`/).slice(1));
      k = end;
    } else if (/[;|&()\n`]/.test(c)) {
      done();
      out.push([]);
    } else if (/\s/.test(c)) done();
    else word = (word ?? "") + c;
  }
  done();
  return [...out, ...inner.flatMap((x) => shellWords(x))].map((c) => c.filter(Boolean)).filter((c) => c.length);
}

/** The commands of a line. `dyn(n)` says what the n-th part is that the code works out. */
function commandsOf(text, dyn = () => ({ told: false })) {
  return shellWords(text).map((c) => c.map((w) => {
    const holes = w.match(/\u0001\d+\u0001/g);
    if (!holes) return { v: w };
    const lead = w.slice(0, w.indexOf("\u0001"));
    if (holes.length === 1 && w === holes[0]) {
      const said = dyn(Number(w.slice(1, -1)));
      // Whether it is told is looked up only where it matters: that notes what it leads to.
      return { v: said.v, node: said.node, range: said.range, lead, get told() { return said.told; } };
    }
    // `${root}/bin/cart`: the file is written, its folder is not.
    return { lead, told: /\/[\w@.-]+$/.test(w) && !SHELL.test(w) };
  })).filter((c) => c.length);
}

/** Asked for nothing but its version or its help. A shell has only the long ones: behind a file, or as `-v`, they are something else. */
const asksVersion = (words, asks = /^(-v|-V|--version|-h|--help)$/) => words.length === 1 && asks.test(words[0].v ?? "");
/** Whether a word behind a script's name, up to `--`, says another package, or can. */
const farOff = (words) => {
  for (const w of words) {
    if (w.v === "--") return false;
    const said = w.v ?? w.lead;
    if (!said || ELSEWHERE.test(said) || ELSEWHERE_TOO.test(said)) return true;
  }
  return false;
};

/**
 * What one command starts: `put(kind, name, more)` for each thing that is written, "npm" for a package's script, "bin" for a program by its
 * name, "script" for a folder or a file without its ending, "file" for a file, "git" for git with words the code works out; `cut()` where the code works it out; `line(word)` for a whole
 * command line it puts together; `other(path, code)` for a program or code that is written and not followed. A script of a shell is a cut.
 */
function judge(words, on) {
  const { put, cut, line, other } = on;
  let k = 0;
  while (words[k] && (/^\w+=/.test(words[k].v ?? words[k].lead ?? "") || BEFORE.test(posix.basename(words[k].v ?? "")))) {
    // It takes in a module before the program begins.
    if (/^NODE_OPTIONS=.*(-r|--require|--import|--loader)\b/.test(words[k].v ?? "") || GIT_ENV.test(words[k].v ?? words[k].lead ?? "")) cut();
    k += 1;
  }
  const [first, ...rest] = words.slice(k);
  if (!first) return;
  if (first.v === undefined && !first.node) return void (first.told || cut());
  const name = first.node ? "node" : posix.basename(first.v.replaceAll("\\", "/")).replace(/\.(exe|cmd)$/, "");
  const again = (more) => judge(more, on);
  /** The first word that is no option, with those behind it; `away` where an option says that another package is meant. */
  const next = (args) => {
    let away = false;
    for (let j = 0; j < args.length; j++) {
      const w = args[j].v ?? args[j].lead ?? "";
      if (ELSEWHERE.test(w)) [away, j] = [true, j + 1];
      else if (ELSEWHERE_TOO.test(w)) away = true;
      else if (!w.startsWith("-")) return { word: args[j], behind: args.slice(j + 1), away };
    }
    return { behind: [], away };
  };

  if (SHELL.test(first.v ?? "") || (/^(source|\.)$/.test(first.v ?? "") && rest.length && /[/.]/.test(rest[0].v ?? "/"))) return void cut();
  if (/^(sh|bash|zsh|dash|ksh|pwsh|powershell)$/.test(name)) {
    const at = rest.findIndex((w) => /^-\w*c$/.test(w.v ?? ""));
    const said = at < 0 ? undefined : rest[at + 1];
    if (said?.v !== undefined) commandsOf(said.v).forEach(again);
    else if (said) line(said);
    // A file, or what comes in by a pipe: `cat setup.sh | sh`.
    else if (!asksVersion(rest, /^--(version|help)$/)) cut();
    return;
  }
  const manages = MANAGER.test(name);
  // Bun's own commands, which find the files themselves.
  if (name === "bun" && /^(test|build|install|i|add|update)$/.test(next(rest).word?.v ?? "")) return void cut();
  if (manages || FETCHES.test(name)) {
    const { word, behind, away } = next(rest);
    // `yarn` alone installs, which runs the package's own scripts.
    if (!word) return void (name === "yarn" && !rest.length && cut());
    if (word.v === undefined) return void cut();
    const from = away || farOff(behind) ? { away: true } : {};
    if (!manages) {
      if (away) return void cut();
      const own = word.v.replace(/(?!^)@[^/]*$/, ""); // `cart@1.2`
      return void (RUNS_FILES.test(own) ? again([{ v: own }, ...behind]) : put("bin", own));
    }
    if (/^run(-script)?$/.test(word.v)) {
      const asked = next(behind);
      if (!asked.word) return;
      if (asked.word.v === undefined) return void cut();
      if (name === "bun" && /[./]/.test(asked.word.v)) return void again([{ v: "node" }, ...behind]);
      return void put("npm", asked.word.v, away || asked.away || farOff(asked.behind) ? { away: true } : {});
    }
    if (/^(exec|x|dlx)$/.test(word.v)) {
      const asked = next(behind);
      if (away || asked.away) return void cut();
      return void (asked.word && again([asked.word, ...asked.behind]));
    }
    if (LIFECYCLE.test(word.v) && name !== "bun") return void put("npm", /^t(st)?$/.test(word.v) ? "test" : word.v, from);
    // `npm pack`, `npm ci`: they run `prepare`, `prepack` and others of the package's scripts.
    if (name === "npm") return void (ONLY_SAYS.test(word.v) || cut());
    if (name === "yarn" && word.v === "workspace") return void put("npm", next(behind.slice(1)).word?.v ?? "?", { away: true });
    if (RUNS_FILES.test(word.v)) return void again([word, ...behind]);
    // `yarn cart`: a script or a program of that name. `bun src/cli.ts` is a file.
    if (name !== "bun" || !/[./]/.test(word.v)) return void put("npm", word.v, { program: true, ...from });
  }
  if (!RUNS_FILES.test(name)) {
    const runs = name === "git" && gitRuns(rest);
    if (runs) return void (runs === true ? cut() : put("git", "git"));
    if (/^[\w@.-]+$/.test(first.v) || /(^|\/)node_modules\/\.bin\/[\w.-]+$/.test(first.v)) put("bin", name);
    else other(first.v);
    return;
  }
  let within = name !== "deno"; // past the command of Deno's own
  for (let j = 0; j < rest.length; j++) {
    const w = rest[j];
    const lead = w.v ?? w.lead ?? "";
    if (WITH_VALUE.test(lead)) {
      j += 1;
      const taken = rest[j]?.v;
      if (/^(\.{1,2})?\//.test(taken ?? "")) put(/\.\w+$/.test(taken) ? "file" : "script", taken);
      else if (rest[j] && taken === undefined && !rest[j].told) cut();
    } else if (WITH_CODE.test(lead)) {
      if (lead === "-m" || (rest[j + 1] && rest[j + 1].v === undefined)) cut();
      return void other(undefined, rest[j + 1]?.v);
    } else if (lead.startsWith("-")) {
      if (/^--(require|import|loader|experimental-loader)=/.test(lead) && (w.v === undefined ? !w.told : /=(\.{1,2})?\//.test(lead))) cut();
    } else if (w.v === undefined) return void (w.told || cut());
    else if (j === 0 && FIRST.test(w.v)) continue;
    else if (!within && !/[./]/.test(w.v)) {
      within = true;
      if (/^(run|test|bench|serve)$/.test(w.v)) continue;
      // `deno task build`
      return void (/^(fmt|lint|check|info|types|doc|cache)$/.test(w.v) || cut());
    } else if (name === "bun" && /^(run|x)$/.test(w.v)) continue;
    else if (/[*?{]/.test(w.v)) return void cut();
    else return void put(/\.\w+$/.test(w.v) ? "file" : "script", w.v);
  }
  // No file: `node --test` finds them itself, and `node` alone reads code from what comes in.
  if (!asksVersion(rest)) cut();
}

/** A text of the code as it is when it runs: `\"` is a quote. */
const unescaped = (text) => (text.includes("\\") ? text.replace(/\\([\s\S])/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c)) : text);

/** What a command line that is written whole starts: { found: [{ kind, name }], cut, other }; `other`: something in it is not followed. */
export function startedBy(text) {
  const all = { found: [], cut: text.length > LONGEST_LINE, other: false };
  const on = { put: (kind, name, more) => all.found.push({ kind, name, ...more }), cut: () => (all.cut = true), line: () => (all.cut = true), other: () => (all.other = true) };
  if (!all.cut) for (const c of commandsOf(text)) judge(c, on);
  return all;
}

/**
 * The starts of one file. `C` is what the reader shares (tokens and their brackets), `r` what it read so far, `starts` whether the file takes
 * in anything that starts programs. Returns { refs, cuts, inside, read, place }: `refs` what is started by name, `cuts` the tokens where it
 * cannot be told, `inside` the tokens given to a program that is started in another folder ({ cwd } where that is written, else { open }),
 * `read` the texts that are done, `place(from, to)` a folder or file the code puts together, as a path beside this file, or null.
 */
export function startsOf({ t, to, is, id, v, skip }, r, starts) {
  const refs = [];
  const cuts = new Set();
  const inside = new Map();
  const read = new Set();
  let current = 0; // the call that is looked at

  // ---------------------------------------------------------------- the constants of the file, looked up when one is asked for
  let values; // name -> where each value it is given begins; null for one that is put together bit by bit
  let handed; // names that whoever calls gives: parameters, and what is taken out of an object
  const collect = () => {
    values = new Map();
    const put = (name, at) => (values.get(name) ?? values.set(name, []).get(name)).push(at);
    for (let i = 0; i < t.length; i++) {
      const name = id(i);
      if (!name || is(i - 1, ".")) continue;
      if (/^(const|let|var)$/.test(v(i - 1))) {
        let k = i + 1;
        if (is(k, ":")) while (k < i + 40 && k < t.length && !is(k, ";") && !is(k, "=")) k = skip(k);
        if (is(k, "=")) put(name, k + 1);
        else values.set(name, values.get(name) ?? []);
      } else if (is(i + 1, "=") && !is(i + 2, "=")) put(name, i + 2);
      // A list that grows, or is given one of its values, later.
      else if (is(i + 1, ".") && is(i + 3, "(") && /^(push|unshift|splice|pop|shift|fill|reverse|sort|copyWithin)$/.test(v(i + 2))) put(name, null);
      else if (is(i + 1, "[") && is(skip(i + 1), "=") && !is(skip(i + 1) + 1, "=")) put(name, null);
      else if (is(i + 1, "+") && is(i + 2, "=")) put(name, null);
    }
    handed = new Set(r.locals.filter((l) => (l.at === undefined ? !l.fn : !/^(const|let|var)$/.test(v(l.at - 1)))).map((l) => l.name));
  };
  const endOf = (k) => {
    let i = k;
    for (; i < t.length; i = skip(i)) {
      if (/^[;,)\]}]$/.test(v(i))) return i;
      if (i > k && t[i].line > t[i - 1].line && !/^[.?:+&|]$/.test(v(i)) && !/^([=.?:+&|]|=>|new|await)$/.test(v(i - 1))) return i;
    }
    return t.length;
  };
  /** The values of a name as [from, to], or null where the file does not say all of them. */
  const valuesOf = (name) => {
    if (!values) collect();
    const all = handed.has(name) ? null : values.get(name);
    return !all?.length || all.length > MOST_VALUES || all.includes(null) ? null : all.map((at) => [at, endOf(at)]);
  };
  const imported = new Set(r.imports.flatMap((m) => [...m.names.map((n) => n.local), m.default]).filter(Boolean));

  /** What stands between two tokens, split where `at` says so, outside every bracket. */
  const split = (from, end, at) => {
    const out = [];
    let a = from;
    for (let k = from; k < end; k = skip(k)) {
      if (!at(k)) continue;
      out.push([a, k]);
      a = k + 1;
    }
    if (a < end) out.push([a, end]);
    return out;
  };
  const argsOf = (open) => split(open + 1, to.get(open) ?? open + 1, (k) => is(k, ","));
  /** `a.b.name(…)` as { on, name, open } when that is all that stands between two tokens. */
  const callAt = (a, b) => {
    let k = is(a, "new") ? a + 1 : a;
    let on = "";
    while (id(k) && is(k + 1, ".") && id(k + 2)) [on, k] = [id(k), k + 2];
    return id(k) && is(k + 1, "(") && skip(k + 1) === b ? { on, name: id(k), open: k + 1 } : null;
  };
  /** Past what only says a value again: brackets around it, `await`, `!`, `as string`, `.href`. */
  const bared = (from, end) => {
    let [a, b] = [from, end];
    for (let n = 0; n < DEEPEST; n++) {
      if (is(a, "await")) a += 1;
      else if (is(a, "(") && skip(a) === b) [a, b] = [a + 1, b - 1];
      else if (is(b - 1, "!")) b -= 1;
      else if (b - a > 2 && is(b - 2, ".") && /^(href|pathname)$/.test(v(b - 1))) b -= 2;
      else if (b - a > 4 && is(b - 1, ")") && is(b - 2, "(") && is(b - 3, "toString") && is(b - 4, ".")) b -= 4;
      else if (b - a > 2 && is(b - 2, "as") && id(b - 1)) b -= 2;
      else break;
    }
    return [a, b];
  };
  const isSelf = (a, b) => (b - a === 1 && is(a, "__filename")) || (b - a === 5 && is(a, "import") && is(a + 2, "meta") && /^(url|filename)$/.test(v(a + 4)));
  const isNode = (a, b) => b - a === 3 && is(a, "process") && is(a + 2, "execPath");
  const isText = (a, b) => b - a === 1 && t[a].t === "str";

  /** A folder or a file as a path beside this one, null where that is not written. */
  const place = (from, end, depth = 0) => {
    const [a, b] = bared(from, end);
    if (a >= b || depth > DEEPEST) return null;
    if (isSelf(a, b)) return "self";
    if (b - a === 1) {
      if (is(a, "__dirname")) return ".";
      const all = id(a) ? valuesOf(id(a)) : null;
      return all?.length === 1 ? place(...all[0], depth + 1) : null;
    }
    if (b - a === 5 && is(a, "import") && is(a + 2, "meta") && is(a + 4, "dirname")) return ".";
    const call = callAt(a, b);
    const args = call ? argsOf(call.open) : [];
    if (!args.length) return null;
    const plain = ([x, y]) => (isText(x, y) ? t[x].v : null);
    if (call.name === "URL") return args.length === 2 && isSelf(...args[1]) && plain(args[0])?.startsWith(".") ? posix.normalize(plain(args[0])) : null;
    const first = place(...args[0], depth + 1);
    if (first === null) return null;
    if (call.name === "dirname") return posix.dirname(first);
    if (/^(fileURLToPath|realpathSync|normalize|String)$/.test(call.name)) return first;
    if (!/^(join|resolve)$/.test(call.name)) return null;
    const parts = args.slice(1).map(plain);
    return parts.some((p) => p === null || (call.name === "resolve" && p.startsWith("/"))) ? null : posix.join(first, ...parts);
  };

  /** A program named without an ending is found as a module is: `fork("./dist/cli")`. One with an ending is read where its text stands. */
  const named = (path) => {
    if (/^[\w@.\-/]+$/.test(path) && !/\.\w+$/.test(path)) refs.push({ at: current, kind: "script", name: path });
    return !SHELL.test(path);
  };
  /** What was found out for the call that is looked at: a name can be reached by many ways. */
  let asked = new Map();
  let askedFor = -1;
  const once = (key, find) => {
    if (askedFor !== current) [asked, askedFor] = [new Map(), current];
    if (!asked.has(key)) {
      const said = find();
      asked.set(key, said);
    }
    return asked.get(key);
  };
  /** Whether the code says which file a value names. One of another file is looked up there (`started`). */
  const told = (from, end, depth = 0) => once(`told ${from} ${end}`, () => tells(from, end, depth));
  const tells = (from, end, depth) => {
    const [a, b] = bared(from, end);
    if (a >= b || depth > DEEPEST) return false;
    if (isSelf(a, b) || isNode(a, b)) return true;
    if (isText(a, b)) return named(t[a].v);
    if (b - a === 1) {
      const name = id(a);
      const all = name && valuesOf(name);
      if (all) return all.every(([x, y]) => told(x, y, depth + 1));
      if (!imported.has(name) || handed?.has(name)) return false;
      refs.push({ at: current, kind: "started", name });
      return true;
    }
    // `a ? x : y`, `x ?? y`, `x || y`: every one of them.
    for (let k = a; k < b; k = skip(k)) {
      if ((is(k, "?") && is(k + 1, "?")) || (is(k, "|") && is(k + 1, "|"))) return told(a, k, depth + 1) && told(k + 2, b, depth + 1);
      if (!is(k, "?") || is(k + 1, ".")) continue;
      let c = k + 1;
      for (let deep = 0; c < b && !(is(c, ":") && !deep); c = skip(c)) deep += is(c, "?") && !is(c + 1, ".") ? 1 : is(c, ":") ? -1 : 0;
      return told(k + 1, c, depth + 1) && told(c + 1, b, depth + 1);
    }
    const names = (text) => /\/[\w@.-]+$/.test(text) && !SHELL.test(text);
    // `${root}/src/cli.js` and `${dir}/${CLI}`.
    if (t[a].t === "str" && is(a + 1, "{")) {
      let k = a;
      let last;
      let before = "";
      while (k < b && t[k]?.t === "str" && is(k + 1, "{")) [before, last, k] = [t[k].v, [k + 2, to.get(k + 1) ?? b], skip(k + 1)];
      if (k !== b - 1 || t[k].t !== "str") return false;
      if (t[k].v) return names(t[k].v);
      return (before.endsWith("/") || last[0] === a + 2) && told(...last, depth + 1);
    }
    const added = split(a, b, (k) => is(k, "+"));
    if (added.length > 1) {
      const [x, y] = added.at(-1);
      if (isText(x, y)) return names(t[x].v);
      const before = t[added.at(-2)[1] - 1];
      return before.t === "str" && before.v.endsWith("/") && told(x, y, depth + 1);
    }
    const call = callAt(a, b);
    const args = call ? argsOf(call.open) : [];
    if (!args.length) return false;
    if (/^(fileURLToPath|pathToFileURL|String|realpathSync|normalize|URL)$/.test(call.name) || (call.name === "resolve" && /^(require|meta)$/.test(call.on))) return told(...args[0], depth + 1);
    if (!/^(join|resolve)$/.test(call.name)) return false;
    const [x, y] = args.at(-1);
    if (!isText(x, y)) return told(x, y, depth + 1);
    // One without an ending is found where its folder is written, too.
    if (/[\w-]\.\w+$/.test(t[x].v)) return !SHELL.test(t[x].v);
    const whole = args.every(([p, q]) => isText(p, q)) ? posix.join(...args.map(([p]) => t[p].v)) : place(a, b);
    return whole !== null && named(whole);
  };

  // ---------------------------------------------------------------- the calls that start something
  /** The folder a program is started in: null where it is this one's, { cwd } where it is written, { open } where it is worked out. */
  const folderOf = (args, depth = 0) => {
    for (const [a, b] of args) {
      if (is(a, "{")) {
        for (const [x, y] of argsOf(a)) {
          if (is(x, ".")) return { open: true };
          if (!is(x, "cwd")) continue;
          const at = is(x + 1, ":") ? place(x + 2, y) : place(x, y);
          return at === null ? { open: true } : { cwd: at };
        }
      } else if (b - a === 1 && id(a) && depth < 2) {
        const all = valuesOf(id(a));
        if (!all) return { open: true };
        const found = all.map((x) => folderOf([x], depth + 1)).find(Boolean);
        if (found) return found;
      }
    }
    return null;
  };
  /** A value given as a word: its text, `node` for the program that runs this, else whether it is told. */
  const wordOf = ([from, end], folder) => {
    const [a, b] = bared(from, end);
    if (a >= b) return { told: false };
    if (isText(a, b)) return { v: unescaped(t[a].v) };
    if (isNode(a, b)) return { node: true };
    if (b - a === 1 && id(a)) {
      const all = valuesOf(id(a));
      if (all?.length === 1) {
        const [x, y] = bared(...all[0]);
        if (isNode(x, y)) return { node: true };
        // A path from the folder it is started in, which is another one.
        if (isText(x, y)) return folder && /[./]/.test(t[x].v) ? { told: false } : { v: unescaped(t[x].v) };
      }
    }
    return { get told() { return told(a, b); }, lead: t[a].t === "str" ? t[a].v : "", range: [a, b] };
  };
  const cut = () => cuts.add(current);
  /** A program by its path, `./tools/run.rb`, or code given as a text. A file that is read is found by its text. */
  const farther = (path, code) => {
    if (path === undefined ? /\b(require|import)\b/.test(code ?? "") : /[\s;&|<>$]/.test(path) || (!harmless(path) && !/\.([cm]?[jt]sx?|py)$/i.test(path))) cut();
  };
  const start = (words, folder) => judge(words, { put: (kind, name, more) => refs.push({ at: current, kind, name, ...more, ...folder }), cut, line: (w) => (w.range ? line(w.range, folder) : cut()), other: farther });
  /** A whole command line: a text, or one put together. */
  function line([from, end], folder, depth = 0) {
    once(`line ${from} ${end}`, () => lined([from, end], folder, depth));
  }
  function lined([from, end], folder, depth) {
    const [a, b] = bared(from, end);
    if (b - a === 1 && id(a)) {
      const all = depth < DEEPEST ? valuesOf(id(a)) : null;
      if (!all) cut();
      for (const x of all ?? []) line(x, folder, depth + 1);
      return;
    }
    const holes = [];
    let text = "";
    const hole = (range) => (text += `\u0001${holes.push(range) - 1}\u0001`);
    for (const [x, y] of split(a, b, (k) => is(k, "+"))) {
      if (t[x].t !== "str") {
        hole([x, y]);
        continue;
      }
      let k = x;
      for (; k < y && t[k].t === "str"; k = skip(k + 1)) {
        text += unescaped(t[k].v);
        read.add(k);
        if (!is(k + 1, "{")) break;
        hole([k + 2, to.get(k + 1) ?? y]);
      }
      // Something is asked of the text: `"node a.js".replace(…)`.
      if (k !== y - 1) return void cut();
    }
    if (text.length > LONGEST_LINE) return void cut();
    for (const c of commandsOf(text, (n) => wordOf(holes[n], folder))) start(c, folder);
  }
  /** The words behind a program: a list, or the name of one. */
  const listed = (range, folder, depth = 0) => {
    if (!range) return [];
    const [a, b] = bared(...range);
    if (is(a, "{")) return [];
    if (is(a, "[") && skip(a) === b) return argsOf(a).flatMap(([x, y]) => (is(x, ".") ? listed([x + 3, y], folder, depth + 1) : [wordOf([x, y], folder)]));
    const all = b - a === 1 && id(a) && depth < DEEPEST ? valuesOf(id(a)) : null;
    return all?.length === 1 ? listed(all[0], folder, depth + 1) : [{ told: false }];
  };

  if (!starts) return { refs, cuts, inside, read, place };
  const taken = r.imports.filter((m) => CORE.test(m.spec));
  const spaces = new Set(taken.flatMap((m) => [m.star, m.default]).filter(Boolean));
  const given = new Map(); // a name here -> [the package that gives it, what it is called there]
  for (const m of r.imports) {
    if (CORE.test(m.spec) || !FROM.test(m.spec)) continue;
    for (const n of m.names) given.set(n.local, [m.spec, n.imported === "default" ? "" : (n.imported ?? "")]);
    for (const n of [m.star, m.default]) if (n) given.set(n, [m.spec, ""]);
  }
  const called = new Map(taken.flatMap((m) => m.names.filter((n) => isStarter(n.imported ?? "")).map((n) => [n.local, n.imported])));
  const kept = new Set(); // where a starter, or what gives them, is given a name of its own, which is followed
  /** Whether a value ends before `k`. */
  const ends = (k) => !t[k] || /^[;,})]$/.test(v(k)) || (t[k].line > t[k - 1].line && !/^[.?|&([+]$/.test(v(k)));
  /** The name a value is given at the `=`; null where others can take it from there: an export, a field, a property. */
  const nameAt = (eq) => {
    const typed = is(eq - 2, ":") && /^(const|let|var)$/.test(v(eq - 4)); // `const run: Run =`
    const at = typed ? eq - 3 : eq - 1;
    const name = id(at);
    if (!name) return null;
    if (/^(const|let|var)$/.test(v(at - 1))) return is(at - 2, "export") ? null : name;
    if (is(at - 1, "import")) return name;
    if (/^[.:,]$/.test(v(at - 1) ?? "")) return null;
    return t.some((_, k) => id(k) === name && /^(let|var)$/.test(v(k - 1))) ? name : null;
  };
  /** What `{ a, b: c } =` that ends at `close` takes out: each(key, name). False where others can take it from there, or it is not read. */
  const unpacked = (close, each) => {
    for (let k = close - 1; k >= 0 && k > close - 60; k--) {
      if (is(k, "{")) return !is(k - 2, "export");
      if (is(k, ".")) return false; // `...rest`
      if (!id(k) || /^[:=]$/.test(v(k - 1) ?? "")) continue;
      if (!is(k + 1, ":")) each(id(k), id(k));
      else if (id(k + 2)) each(id(k), id(k + 2));
    }
    return false;
  };
  const taking = (key, name) => isStarter(key) && called.set(name, key);
  for (let i = 1; i < t.length; i++) {
    if (!is(i, "=") || is(i + 1, "=")) continue;
    // `const cp = require("child_process")`, `const { spawn: start } = require(…)`, `const run = promisify(execFile)`.
    const k0 = is(i + 1, "await") ? i + 2 : i + 1;
    if (/^(require|import)$/.test(v(k0)) && is(k0 + 1, "(") && t[k0 + 2]?.t === "str" && FROM.test(t[k0 + 2].v)) {
      const pack = t[k0 + 2].v;
      const core = CORE.test(pack);
      const whole = (name) => (core ? spaces.add(name) : given.set(name, [pack, ""]));
      const part = (key, name) => (key === "default" ? whole(name) : core ? taking(key, name) : given.set(name, [pack, key]));
      if (is(k0 + 4, ".")) {
        // `= require("child_process").spawnSync`
        const name = id(k0 + 5) && ends(k0 + 6) ? nameAt(i) : null;
        if (name) {
          part(id(k0 + 5), name);
          kept.add(k0 + 5);
        }
      } else if (is(i - 1, "}") ? unpacked(i - 1, part) : nameAt(i) && ends(k0 + 4)) {
        if (!is(i - 1, "}")) whole(nameAt(i));
        kept.add(k0);
      }
    }
    // `promisify(require("child_process").exec)`
    const inner = is(i + 1, "promisify") ? i + 3 : is(i + 3, "promisify") ? i + 5 : 0;
    const last = inner && (to.get(inner - 1) ?? inner);
    if (inner && ends(last + 1) && nameAt(i)) {
      for (let k = inner; k < last; k++) {
        if (!isStarter(id(k) ?? "") || k !== last - 1) continue;
        called.set(nameAt(i), id(k));
        kept.add(k);
      }
    }
    if (!spaces.has(id(i + 1))) continue;
    // `run = cp.execSync` and `{ execSync: run } = cp`.
    if (is(i + 2, ".") && isStarter(id(i + 3) ?? "") && ends(i + 4) && nameAt(i)) {
      called.set(nameAt(i), id(i + 3));
      kept.add(i + 3);
    }
    if (is(i - 1, "}") && ends(i + 2) && unpacked(i - 1, taking)) kept.add(i + 1);
  }
  for (let k = 0; k < t.length; k++) {
    // `export { execSync } from "child_process"`: whoever takes it from here calls it.
    if (is(k, "export")) {
      const end = is(k + 1, "{") ? skip(k + 1) : is(k + 1, "*") ? (is(k + 2, "as") ? k + 4 : k + 2) : 0;
      if (end && is(end, "from") && t[end + 1]?.t === "str" && FROM.test(t[end + 1].v)) cuts.add(k);
    }
    // `module.exports = require("child_process")`, `start(require("child_process"))`: neither followed by a name, nor given one.
    if (kept.has(k) || is(k - 1, ".") || !/^(require|import)$/.test(v(k)) || !is(k + 1, "(") || t[k + 2]?.t !== "str" || !FROM.test(t[k + 2].v)) continue;
    let [a, b] = [k - 1, k + 4];
    while (is(a, "await") || (is(a, "(") && is(b, ")") && (!id(a - 1) || /^(await|return)$/.test(id(a - 1))))) [a, b] = is(a, "await") ? [a - 1, b] : [a - 1, b + 1];
    if (!is(b, ".") && !is(b, "?") && !is(a, "typeof") && t[a] && !/^[;{}]$/.test(v(a))) cuts.add(k);
  }
  /** Whether a name is called at `i`, or asked for something of it. */
  const isCalled = (i) => /^[(<.]$/.test(v(i + 1)) || t[i + 1]?.t === "str" || (is(i + 1, "?") && is(i + 2, "."));
  /** Whether it only stands there: where it is taken in or declared, as a type or a key, or given to a mock. `a`: where its chain begins. */
  const onlyNamed = (i, a) => {
    if (/^(=|=>|from)$/.test(v(i + 1)) || /^(typeof|import|function)$/.test(v(a - 1) ?? "")) return true;
    if (/^(const|let|var)$/.test(v(a - 1) ?? "")) return !is(a - 2, "export");
    if (is(i + 1, ":")) return !/^([?|&=+]|=>)$/.test(v(a - 1) ?? "");
    if (is(i + 1, "?")) return !is(i + 2, "?");
    // `const run = execSync as jest.Mock`, `spawn as unknown as ReturnType<typeof vi.fn>`
    if (is(i + 1, "as")) for (let k = i + 2; k < i + 14 && t[k]?.line === t[i].line && !/^[;,)]$/.test(v(k)); k++) if (/^(vi|jest|Mock|Mocked\w*|MockInstance|SinonStub)$/.test(id(k) ?? "")) return true;
    if (is(a - 1, "(")) {
      if (ONLY_NAMED.test(id(a - 2) ?? "")) return true;
      const end = skip(a - 1);
      if (is(i + 1, "as") && is(end, ".") && /^mock/.test(v(end + 1))) return true; // `(execSync as Mock).mockReturnValue(…)`
    }
    // `import { execSync } from`, `const { execSync } =`
    for (let k = i, n = 0; k < t.length && n < 60 && !/^[;)\]]$/.test(v(k)); n++, k = skip(k)) if (is(k, "}")) return is(k + 1, "from") || (is(k + 1, "=") && !is(k + 2, "="));
    return false;
  };
  for (let i = 0; i < t.length; i++) {
    const name = id(i);
    if (!name) continue;
    current = i;
    const member = is(i - 1, ".") && !is(i - 2, ".");
    if (name === "$" && (!member || is(i - 2, "Bun"))) {
      // `$`…``, `$.sync`…``
      const from = is(i + 1, ".") && id(i + 2) ? i + 3 : i + 1;
      if (t[from]?.t === "str") {
        let end = from;
        while (is(end + 1, "{") && t[skip(end + 1)]?.t === "str") end = skip(end + 1);
        line([from, end + 1], null);
        continue;
      }
      // `$({ cwd })`npm run build``: what is set first is not read.
      if (is(from, "(") && t[skip(from)]?.t === "str") {
        cut();
        continue;
      }
    }
    // `require("child_process").execSync(…)`, `(await import("child_process")).default.execSync(…)`
    const base = member && is(i - 2, "default") && is(i - 3, ".") ? i - 4 : i - 2;
    let close = base;
    while (is(close, ")") && is(close - 1, ")")) close -= 1;
    const asked = member && is(close, ")") && t[close - 1]?.t === "str" && is(close - 2, "(") && /^(require|import)$/.test(v(close - 3)) && FROM.test(t[close - 1].v) ? t[close - 1].v : "";
    const ofSpace = member && !is(base - 1, ".") && spaces.has(id(base));
    const of = asked && !CORE.test(asked) ? [asked, name] : member ? (given.has(id(base)) && !is(base - 1, ".") && !given.get(id(base))[1] ? [given.get(id(base))[0], name] : null) : given.get(name);
    const means = of ? meaning(...of) : undefined;
    const whole = !member && (spaces.has(name) || (of && !of[1])); // the package itself
    const starter = whole || (member ? (ofSpace || CORE.test(asked)) && isStarter(name) : called.has(name)) || (of && means !== null);
    // `start(cp.execSync)`, `export { execSync }`, `{ execSync }`, `execSync.call(null, …)`: what is called there is not seen here.
    if (starter && ((is(i + 1, ".") && /^(call|apply|bind)$/.test(v(i + 2))) || (!kept.has(i) && !isCalled(i) && !onlyNamed(i, member ? base : i)))) {
      cut();
      continue;
    }
    if (means === null || (of && !member && is(i + 1, ".") && !of[1])) continue;
    if (means === "?" && (/^[(<]$/.test(v(i + 1)) || t[i + 1]?.t === "str")) {
      cut();
      continue;
    }
    // `new Deno.Command("cart", …)`
    if (member && is(i - 2, "Deno") && /^(Command|run)$/.test(name)) {
      cut();
      continue;
    }
    if (of && t[i + 1]?.t === "str") {
      let end = i + 1;
      while (is(end + 1, "{") && t[skip(end + 1)]?.t === "str") end = skip(end + 1);
      line([i + 1, end + 1], null);
      continue;
    }
    if (of && is(i + 1, "(") && t[skip(i + 1)]?.t === "str") {
      cut();
      continue;
    }
    const worker = /^(Shared)?Worker$/.test(name) && is(member ? i - 3 : i - 1, "new");
    const bun = member && is(i - 2, "Bun");
    const own = means ?? (member ? (bun || asked || ofSpace ? name : "") : (called.get(name) ?? name));
    if (!worker && (!isStarter(own) || (bun && !/^spawn/.test(own)))) continue;
    let open = is(i + 1, "?") && is(i + 2, ".") ? i + 3 : i + 1;
    if (is(open, "<")) while (open < i + 12 && !is(open, "(")) open += 1;
    if (!is(open, "(") || is((to.get(open) ?? open) + 1, "{") || is(i - 1, "function")) continue;
    const args = argsOf(open);
    if (!args.length) continue;
    if (worker) {
      // `new Worker("mails", async (job) => …)` takes jobs from a queue: what it runs stands there.
      const works = args[1] && (is(args[1][0], "async") || split(...args[1], (k) => is(k, "=>")).length > 1);
      if (!works && !told(...args[0])) cut();
      continue;
    }
    const settings = bun && is(args[0][0], "{") ? args[0] : null; // the form with one object, whose `cmd` holds the words
    const folder = folderOf(args.slice(settings ? 0 : 1).filter(([a]) => !is(a, "[")));
    if (folder) for (const [n, [a, b]] of args.entries()) if (n === 0 || is(a, "[")) for (let k = a; k < b; k++) inside.set(k, folder);
    if (LINE.test(own)) line(args[0], folder);
    else if (MODULE.test(own)) {
      const w = wordOf(args[0], folder);
      if (w.v === undefined) w.told || cut();
      else refs.push({ at: i, kind: /\.\w+$/.test(w.v) ? "file" : "script", name: w.v, ...folder });
    } else if (bun) {
      const cmd = settings && argsOf(settings[0]).find(([a]) => is(a, "cmd") && is(a + 1, ":"));
      const words = listed(cmd ? [cmd[0] + 2, cmd[1]] : args[0], folder);
      if (words.length) start(words, folder);
      else cut();
    }
    else {
      const words = [wordOf(args[0], folder), ...listed(args[1], folder)];
      // With `shell` it is a command line, and so is a program with a space in its name.
      const asLine = args.some(([a]) => is(a, "{") && argsOf(a).some(([x]) => is(x, "shell") && !(is(x + 1, ":") && is(x + 2, "false")))) || /\s/.test(words[0].v ?? "");
      if (!asLine) start(words, folder);
      else if (words.length === 1) line(args[0], folder);
      else if (words.every((w) => w.v !== undefined)) for (const c of commandsOf(words.map((w) => w.v).join(" "))) start(c, folder);
      else {
        if (words.some((w) => /[\s;&|]/.test(w.v ?? ""))) cut();
        start(words, folder);
      }
    }
  }
  return { refs, cuts, inside, read, place };
}
