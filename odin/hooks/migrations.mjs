/**
 * What a PostgreSQL migration does, by name only (ODIN-768): one entry for each statement, its kind, its table and marks. The file stays
 * on this machine. A statement this cannot tell is `other`, which a person reads before the release. Standard library only.
 *
 * Run as `node migrations.mjs [target branch]`, it prints the entries of the migrations this branch adds, for odin_check_release.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = String.raw`((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))?)`;
const IF = String.raw`(?:IF\s+(?:NOT\s+)?EXISTS\s+)?`;
const re = (s) => new RegExp("^" + s, "i");

/** The statements of a file: comments out, text and function bodies blanked, split at `;`. */
export function split(sql) {
  let out = "";
  const s = String(sql ?? "");
  for (let i = 0; i < s.length; ) {
    const rest = s.slice(i, i + 64);
    let m;
    if (rest.startsWith("--")) i = s.indexOf("\n", i) < 0 ? s.length : s.indexOf("\n", i);
    else if (rest.startsWith("/*")) {
      let depth = 1;
      for (i += 2; i < s.length && depth; i++) {
        if (s.startsWith("/*", i)) (depth++, i++);
        else if (s.startsWith("*/", i)) (depth--, i++);
      }
      out += " ";
    } else if ((m = rest.match(/^\$[A-Za-z_0-9]*\$/))) {
      const end = s.indexOf(m[0], i + m[0].length);
      i = end < 0 ? s.length : end + m[0].length;
      out += "''";
    } else if (s[i] === "'") {
      const escapes = /(?:^|[^\w])e$/i.test(out.slice(-2));
      for (i++; i < s.length; i++) {
        if (escapes && s[i] === "\\") i++;
        else if (s[i] === "'" && s[i + 1] === "'") i++;
        else if (s[i] === "'") break;
      }
      i++;
      out += "''";
    } else if (s[i] === '"') {
      const end = s.indexOf('"', i + 1);
      out += s.slice(i, end < 0 ? s.length : end + 1);
      i = end < 0 ? s.length : end + 1;
    } else out += s[i++];
  }
  return out.split(";").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** Split at commas that are in no bracket. */
function parts(text) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const c of text) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) (out.push(cur.trim()), (cur = ""));
    else cur += c;
  }
  return [...out, cur.trim()].filter(Boolean);
}

/** A default that is the same for every row: a constant, or the time the statement began. */
const STABLE = /^(?:''|-?\d[\d.]*|true|false|null|now\(\)|current_\w+|array\[\s*\]|\(\s*(?:''|-?\d[\d.]*)\s*\))(?:\s*::\s*[\w\s."[\]()]+?)?(?=\s+(?:NOT|NULL|CHECK|UNIQUE|PRIMARY|REFERENCES|CONSTRAINT|COLLATE)\b|\s*$)/i;

function constraint(text, table) {
  const marks = [/\bNOT\s+VALID\b/i.test(text) && "not_valid", /\bUSING\s+INDEX\b/i.test(text) && "using_index"].filter(Boolean);
  const kind = /\bFOREIGN\s+KEY\b/i.test(text) ? "add_foreign_key" : /\bPRIMARY\s+KEY\b/i.test(text) ? "add_primary_key" : /\bCHECK\b/i.test(text) ? "add_check" : /\bUNIQUE\b/i.test(text) ? "add_unique" : "other";
  return [{ kind, table, marks }];
}

/** One action of an ALTER TABLE; a column added with its own constraint is two. */
function action(a, table) {
  const one = (kind, marks = []) => [{ kind, table, marks }];
  if (/^ADD\s+(?:CONSTRAINT|FOREIGN|PRIMARY|UNIQUE|CHECK|EXCLUDE)\b/i.test(a)) return constraint(a, table);
  if (/^ADD\b/i.test(a)) {
    const marks = [];
    const d = a.match(/\bDEFAULT\s+(.*)$/i);
    if (/\bNOT\s+NULL\b/i.test(a) || /\bPRIMARY\s+KEY\b/i.test(a)) marks.push("not_null");
    if (/\bGENERATED\b/i.test(a) || /\s(?:small|big)?serial\b/i.test(a)) marks.push("generated");
    else if (d) marks.push(STABLE.test(d[1]) ? "default" : "volatile_default");
    const extra = [[/\bREFERENCES\b/i, "add_foreign_key"], [/\bUNIQUE\b/i, "add_unique"], [/\bPRIMARY\s+KEY\b/i, "add_primary_key"], [/\bCHECK\s*\(/i, "add_check"]].filter(([r]) => r.test(a));
    // A key or a check on a new column without a value for old rows has nothing to break.
    const valued = d || marks.includes("generated");
    const counted = extra.map(([, kind]) => kind).filter((kind) => valued || kind === "add_unique" || kind === "add_primary_key");
    return [...one("add_column", marks), ...counted.flatMap((kind) => one(kind))];
  }
  if (/^DROP\s+CONSTRAINT\b/i.test(a)) return one("drop_constraint");
  if (/^DROP\b/i.test(a)) return one("drop_column");
  if (/^VALIDATE\s+CONSTRAINT\b/i.test(a)) return one("validate_constraint");
  if (/^RENAME\s+TO\b/i.test(a)) return one("rename_table");
  if (/^RENAME\s+CONSTRAINT\b/i.test(a)) return one("drop_constraint");
  if (/^RENAME\b/i.test(a)) return one("rename_column");
  if (/^(?:ENABLE|DISABLE|FORCE|NO\s+FORCE)\s+ROW\s+LEVEL\s+SECURITY\b/i.test(a)) return one("row_security");
  const c = a.match(re(String.raw`ALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[\w$]+)\s+(.*)$`));
  if (c) {
    if (/^(?:SET\s+DATA\s+)?TYPE\b/i.test(c[1])) return one("alter_type");
    for (const [r, kind] of [[/^SET\s+NOT\s+NULL/i, "set_not_null"], [/^DROP\s+NOT\s+NULL/i, "drop_not_null"], [/^SET\s+DEFAULT/i, "set_default"], [/^DROP\s+DEFAULT/i, "drop_default"]]) if (r.test(c[1])) return one(kind);
  }
  return one("other");
}

const SIMPLE = [
  [re(String.raw`CREATE\s+(?:(?:GLOBAL|LOCAL|TEMP|TEMPORARY|UNLOGGED)\s+)*TABLE\s+${IF}${NAME}`), "create_table"],
  [re(String.raw`CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?${IF}(?:(?!ON\b)\S+\s+)?ON\s+(?:ONLY\s+)?${NAME}`), "create_index"],
  [re(String.raw`TRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?${NAME}`), "truncate"],
  [re(String.raw`UPDATE\s+(?:ONLY\s+)?${NAME}`), "update"],
  [re(String.raw`DELETE\s+FROM\s+(?:ONLY\s+)?${NAME}`), "delete"],
  [re(String.raw`INSERT\s+INTO\s+${NAME}`), "insert"],
  [re(String.raw`LOCK\s+(?:TABLE\s+)?(?:ONLY\s+)?${NAME}`), "lock_table"],
  [re(String.raw`VACUUM\s+(?:\(\s*FULL[^)]*\)|FULL)\s*(?:${NAME})?`), "vacuum_full"],
  [re(String.raw`CLUSTER\s+${NAME}`), "cluster"],
  [re(String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s.*?\sON\s+${NAME}`), "create_trigger"],
  [re(String.raw`DROP\s+TRIGGER\s+${IF}\S+\s+ON\s+${NAME}`), "drop_trigger"],
  [re(String.raw`(?:CREATE|ALTER|DROP)\s+POLICY\s+${IF}(?:"[^"]+"|\S+)\s+ON\s+${NAME}`), "policy"],
  [re(String.raw`DROP\s+INDEX\b`), "drop_index"],
  [re(String.raw`REINDEX\b`), "reindex"],
  [re(String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\b`), "create_view"],
  [re(String.raw`DROP\s+(?:MATERIALIZED\s+)?VIEW\b`), "drop_view"],
  [re(String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b`), "create_function"],
  [re(String.raw`DROP\s+(?:FUNCTION|PROCEDURE)\b`), "drop_function"],
  [re(String.raw`CREATE\s+TYPE\b`), "create_type"],
  [re(String.raw`ALTER\s+TYPE\s+\S+\s+ADD\s+VALUE\b`), "add_enum_value"],
  [re(String.raw`DROP\s+TYPE\b`), "drop_type"],
  [re(String.raw`GRANT\b`), "grant"],
  [re(String.raw`REVOKE\b`), "revoke"],
  [re(String.raw`COMMENT\s+ON\b`), "comment"],
  [re(String.raw`SET\s+(?:LOCAL\s+|SESSION\s+)?lock_timeout\b`), "set_lock_timeout"],
];
/** Says nothing about a table: the transaction's own words. */
const QUIET = /^(?:BEGIN|COMMIT|START\s+TRANSACTION|END|SET\s+(?:LOCAL\s+|SESSION\s+)?statement_timeout)\b/i;
const MARKED = [[/\bCONCURRENTLY\b/i, "concurrently", /^(?:create_index|drop_index|reindex)$/], [/\bWHERE\b/i, "where", /^(?:update|delete)$/]];

/** The entries `odin_check_release` takes as `statements`, for the text of the change's migrations in their order. */
export function statementsOf(sql) {
  return split(sql).flatMap((s) => {
    if (QUIET.test(s)) return [];
    const alter = s.match(re(String.raw`ALTER\s+TABLE\s+${IF}(?:ONLY\s+)?${NAME}\s*\*?\s+(.*)$`));
    if (alter) return parts(alter[2]).flatMap((a) => action(a, alter[1]));
    const drop = s.match(re(String.raw`DROP\s+TABLE\s+${IF}(.*?)(?:\s+(?:CASCADE|RESTRICT))?$`));
    if (drop) return parts(drop[1]).map((table) => ({ kind: "drop_table", table, marks: [] }));
    for (const [r, kind] of SIMPLE) {
      const m = s.match(r);
      if (m) return [{ kind, table: m[1] ?? "", marks: MARKED.filter(([w, , of]) => of.test(kind) && w.test(s)).map(([, mark]) => mark) }];
    }
    return [{ kind: "other", table: "", marks: [] }];
  });
}

/** In a folder named for migrations, or numbered as the tools number them: Drizzle's 0001_name.sql, a timestamp, Flyway's V2__name.sql. */
const MIGRATION = /(?:^|\/)(?:migrations?\/.*|\d{3,}[_-][^/]*|[VR]\d*[\d._]*__[^/]*)$/i;

/** What stands beside migrations and changes no table: a tool's own notes, a reader's, a test. */
const HARMLESS = /(?:^|\/)(?:__init__\.py|readme[^/]*|\.[^/]+|migration_lock\.toml|meta\/[^/]+\.json)$|\.(?:test|spec)\.|\.(?:d\.ts|md|txt|snap)$/i;

/** The migrations a branch adds (ODIN-1168), in name order: `read`, the SQL files this can read, without those that take one back; and
 * `unread`, what only a person can read: a migration in another language, or an SQL file whose name does not say what it is. */
export function added(list) {
  const files = list.split(/[\0\n]/).map((f) => f.trim()).filter((f) => f && !/\bdown\.sql$/i.test(f)).sort();
  const sql = files.filter((f) => /\.sql$/i.test(f));
  const read = sql.filter((f) => MIGRATION.test(f));
  const code = files.filter((f) => !sql.includes(f) && (/(?:^|\/)migrations?\//i.test(f) || /(?:^|\/)changelogs?\/.*\.(?:xml|ya?ml|json)$/i.test(f)) && !HARMLESS.test(f));
  return { read, unread: [...sql.filter((f) => !read.includes(f)), ...code].sort() };
}

function main(target) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 }).trim();
  const root = git("rev-parse", "--show-toplevel");
  const base = target || git("rev-parse", "--abbrev-ref", "origin/HEAD");
  const { read: files, unread } = added(git("diff", "--name-only", "-z", "--diff-filter=A", `${base}...HEAD`));
  console.log(JSON.stringify({ files: files.length, statements: files.flatMap((f) => statementsOf(readFileSync(join(root, f), "utf8"))), unread }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (e) {
    console.error(`The migrations of this branch could not be read: ${String(e.stderr || e.message).trim().split("\n")[0]}`);
    process.exitCode = 1;
  }
}
