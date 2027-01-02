import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { argv, checksOf, cleanEnv, leftOut, looksOnly, notStarted, parseArgs, PROGRAMS, run, sampleOf, startable, told, wrong } from "./check.mjs";
import { endedOf } from "./runner.mjs";

const write = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
};
function work(t, was, now) {
  const root = mkdtempSync(join(tmpdir(), "odin-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  write(root, was);
  git("add", "-A");
  git("commit", "-qm", "start");
  git("checkout", "-qb", "work");
  write(root, now);
  return root;
}
const checks = (files) => checksOf({ paths: Object.keys(files), text: (p) => files[p] ?? "" });

test("a package inside another whose own check nothing at the top runs is named, not passed over", () => {
  const left = (files) => leftOut({ paths: Object.keys(files), text: (p) => files[p] ?? "" });
  const own = JSON.stringify({ scripts: { lint: "eslint .", typecheck: "tsc --noEmit" } });
  assert.deepEqual(left({ "package.json": '{"private":true}', "web/package.json": own, "docs/package.json": "{}", "Cargo.toml": "" }), ["web"]);
  assert.deepEqual(left({ "package.json": '{"scripts":{"lint":"turbo run lint"}}', "web/package.json": own }), ["web (typecheck)"]);
  assert.deepEqual(left({ "web/package.json": own }), []);
  // One kind of check that is run everywhere says nothing of the other, and one that names a package nothing of the rest.
  const of = (scripts, name) => JSON.stringify({ name, scripts });
  const both = { lint: "eslint .", typecheck: "tsc --noEmit" };
  for (const [lint, want] of [
    ["turbo run lint", ["api (typecheck)", "web (typecheck)"]], ["turbo run lint typecheck", []], ["npm run all", []], ['concurrently "npm:all"', []], ["run-p al*", []], ["nx run-many -t lint,typecheck", []],
    ['turbo run lint --filter="web" && concurrently "eslint ."', ["api", "web (typecheck)"]], ['concurrently "pnpm --filter web lint && pnpm --filter web typecheck"', ["api"]],
    ["npm run lint -w @acme/web", ["api", "web (typecheck)"]], ["pnpm -F web lint", ["api", "web (typecheck)"]], ['concurrently "pnpm --filter web lint" "pnpm --filter api typecheck"', ["api (lint)", "web (typecheck)"]], ['concurrently "turbo run lint" "turbo run typecheck"', []],
    ["npm run lint --workspace=web", ["api", "web (typecheck)"]], ["pnpm --filter @acme/web lint", ["api", "web (typecheck)"]], ["yarn workspace @acme/api lint", ["api (typecheck)", "web"]],
    ["pnpm --filter './web' lint && pnpm --filter=api typecheck", ["api (lint)", "web (typecheck)"]], ["turbo run lint typecheck --filter=!api", ["api"]], ["pnpm --filter '@acme/*' lint", ["api (typecheck)", "web (typecheck)"]], ["eslint .", ["api", "web"]],
  ]) assert.deepEqual(left({ "package.json": of({ lint, ...(/\bal[l*]/.test(lint) ? { all: "turbo run lint typecheck" } : {}) }), "web/package.json": of(both, "@acme/web"), "api/package.json": of(both, "@acme/api") }), want, lint);
});

test("a package with settings for its types and no script for them is named, unless the top's own settings hold its files (ODIN-1154)", () => {
  const left = (top) => {
    const files = { "package.json": '{"scripts":{"lint":"eslint ."}}', "web/package.json": "{}", "web/tsconfig.json": "{}", ...(top ? { "tsconfig.json": top } : {}) };
    return leftOut({ paths: Object.keys(files), text: (p) => files[p] ?? "" });
  };
  for (const top of ["", '{"include":["src"]}', '{"exclude":["web"]}', '{"files":[]}', '{"files":["a.ts"]}', '{"files":[],"references":[{"path":"./api"}]}']) assert.deepEqual(left(top), ["web (types)"], top);
  for (const top of ["{}", '{"include":["web/src"]}', '{"include":["**/*"]}', '{"include":["./*/src"]}', '{"exclude":["node_modules","**/*.test.ts"]}', '{"files":[],"references":[{"path":"./web"}]}']) assert.deepEqual(left(top), [], top);
});

test("types are asked where a tsconfig.json holds no file of its own, or named as not checked", () => {
  const top = '{ "files": [], /* parts */ "references": [{ "path": "./tsconfig.app.json" }, { "path": "node" }], }';
  const parts = { "tsconfig.json": top, "tsconfig.app.json": '{ "include": ["src"] }', "node/tsconfig.json": "{}" };
  const each = ["npx tsc --noEmit -p tsconfig.app.json", "npx tsc --noEmit -p node/tsconfig.json"];
  const held = (files) => notStarted({ paths: Object.keys(files), text: (p) => files[p] ?? "" });
  assert.deepEqual(checks({ "package.json": "{}", ...parts }), each);
  assert.deepEqual(checks({ "package.json": JSON.stringify({ scripts: { typecheck: "tsc --noEmit" } }), ...parts }), [...each, "npm run typecheck"], "a script that looks at nothing");
  const split = { "package.json": JSON.stringify({ scripts: { typecheck: "tsc -b" } }), ...parts };
  assert.deepEqual([checks(split), held(split)], [each, ["typecheck"]]);
  const built = { "package.json": "{}", ...parts, "node/tsconfig.json": '{ "references": [{ "path": "../lib" }] }' };
  assert.deepEqual([checks(built), held(built)], [[], ["tsc --build"]], "one that needs another built first");
  assert.deepEqual(checks({ "package.json": "{}", "tsconfig.json": '{ "include": ["src"], "references": [{ "path": "lib" }] }' }), ["npx tsc --noEmit"]);
});

test("a script that asks a tsconfig.json without files is not enough, however it is written", () => {
  const parts = { "tsconfig.json": '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }', "tsconfig.app.json": '{ "include": ["src"] }' };
  const of = (typecheck, more = {}) => checks({ "package.json": JSON.stringify({ scripts: { typecheck, ...more } }), ...parts });
  const app = "npx tsc --noEmit -p tsconfig.app.json";
  for (const s of ["npx tsc --noEmit", "tsc --noEmit -p tsconfig.json", "tsc -p . --noEmit", "tsc --noEmit --pretty", "tsc --noEmit --skipLibCheck", "vue-tsc --noEmit", "eslint . && tsc --noEmit", "NODE_OPTIONS=--max-old-space-size=4096 tsc --noEmit", "npx --no-install tsc --noEmit", "pnpm -s tsc --noEmit"]) assert.deepEqual(of(s), [app, "npm run typecheck"], s);
  for (const s of ["npm run types", "npm run -s types", "run-p types*"]) assert.ok(!looksOnly({ typecheck: s, types: "tsc --noEmit" }, "typecheck") || of(s, { types: "tsc --noEmit" }).includes(app), s);
  assert.deepEqual(of("npm run types", { types: "tsc --noEmit" }), [app, "npm run typecheck"]);
  const all = { "package.json": JSON.stringify({ scripts: { typecheck: "turbo run typecheck" } }), "web/package.json": JSON.stringify({ scripts: { typecheck: "tsc --noEmit" } }), "web/tsconfig.json": parts["tsconfig.json"], "web/tsconfig.app.json": "{}" };
  assert.deepEqual(checks(all), [`(cd web && ${app})`, "npm run typecheck"], "one run by a tool from the top");
  assert.deepEqual(of("tsc --noEmit -p tsconfig.app.json"), ["npm run typecheck"], "one that names the part looks at it");
  assert.deepEqual(checks({ "package.json": "{}", ...parts, "tsconfig.json": parts["tsconfig.json"].replace("files", "include") }), [app]);
  assert.deepEqual(checks({ "package.json": "{}", ...parts, "tsconfig.json": `\uFEFF${parts["tsconfig.json"]}` }), [app]);
});

test("a package whose files the compiler cannot read is asked by a tool that can, or named as not checked", () => {
  const held = (files) => notStarted({ paths: Object.keys(files), text: (p) => files[p] ?? "" });
  const parts = { "tsconfig.json": '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }', "tsconfig.app.json": '{ "include": ["src"] }', "src/App.vue": "<template />" };
  const vue = { "package.json": JSON.stringify({ scripts: { "type-check": "vue-tsc --build" }, devDependencies: { "vue-tsc": "3" } }), ...parts };
  assert.deepEqual([checks(vue), held(vue)], [["npx vue-tsc --noEmit -p tsconfig.app.json"], ["type-check"]]);
  const one = { "package.json": '{"devDependencies":{"vue-tsc":"3"}}', "tsconfig.json": "{}", "src/App.vue": "" };
  assert.deepEqual(checks(one), ["npx vue-tsc --noEmit"]);
  for (const [file, tool] of [["App.vue", "vue-tsc"], ["App.svelte", "svelte-check"], ["Page.astro", "astro check"]]) {
    const bare = { "package.json": "{}", "tsconfig.json": "{}", [`src/${file}`]: "" };
    assert.deepEqual([checks(bare), held(bare)], [[], [tool]]);
  }
  const apart = { "package.json": "{}", "tsconfig.json": "{}", "web/package.json": "{}", "web/App.vue": "" };
  assert.deepEqual(checks(apart), ["npx tsc --noEmit"], "one of a package inside is that one's");
});

test("a repository's checks come from its own files, once for a workspace, and none writes", () => {
  const scripts = (s) => JSON.stringify({ scripts: s });
  assert.deepEqual(checks({ "Cargo.toml": "[workspace]", "crates/a/Cargo.toml": "" }), ["cargo check --workspace --all-targets"]);
  assert.deepEqual(checks({ "package.json": scripts({ typecheck: "tsc --noEmit", lint: "eslint --fix" }), "pnpm-lock.yaml": "", "apps/x/package.json": scripts({ lint: "eslint" }) }), ["pnpm run typecheck"]);
  assert.deepEqual(checks({ "web/package.json": scripts({ lint: "eslint" }), "web/tsconfig.json": "" }), ["(cd web && npx tsc --noEmit)", "(cd web && npm run lint)"]);
  assert.deepEqual(checks({ "go.mod": "", "py/pyproject.toml": "[tool.ruff]\n[tool.mypy]\n" }), ["go vet ./...", "(cd py && ruff check --no-fix .)", "(cd py && mypy .)"]);
  assert.deepEqual(checks({ "README.md": "" }), []);
  assert.deepEqual(checks({ "go.mod": "", "tools/go.mod": "", "vendor/x/go.mod": "" }), ["go vet ./...", "(cd tools && go vet ./...)"], "a module inside another is not entered from there");
  for (const lint of ["lint-staged", "npx lint-staged --quiet", "npm run lint:fix","biome check --apply .", "prettier --write .", "prettier -w .", "dprint fmt", "deno fmt && deno lint", "black .", "isort . && eslint", "tsc && eslint", "eslint . > report.txt"]) assert.deepEqual(checks({ "package.json": scripts({ lint }) }), [], lint);
  for (const lint of ["npm exec tsc -- --noEmit", "npm exec -- tsc --noEmit", "npm exec eslint .", "pnpm exec tsc --noEmit", "npx tsc --noEmit", "next lint", "cargo fmt --all -- --check", "black --check -- src", "eslint . --concurrency=auto", "eslint src/**/*.{ts,tsx} {src,my-tests}/**", "eslint . --cache-location .eslintcache", "eslint . --cache-location=.cache/eslint.json", "npm run -s format", "npm run format -s", "yarn -s format", "npm-run-all -p format format", "RUSTFLAGS='-D warnings -Dunused' cargo clippy -- -D warnings", "cargo clippy --workspace --all-targets -- -Dwarnings", "eslint . --cache --cache-location node_modules/.cache/eslint", "tsc -p tsconfig.json --noEmit", "npm run format -- src", "npm run format --if-present", "pnpm format --log-level warn", "concurrently --names=a,b --kill-others-on-fail \"eslint .\" npm:format", "shellcheck -x -s bash a.sh", "stylelint '**/*.css' --allow-empty-input", "CI=true NODE_ENV=test eslint .", "ESLINT_USE_FLAT_CONFIG='false' eslint .", "NODE_OPTIONS='--max-old-space-size=4096' eslint .", "RUSTFLAGS='-D warnings' cargo clippy", "eslint . -f @microsoft/eslint-formatter-sarif", "bunx --no-install eslint .", "markdownlint . -c conf.json", "cspell .", "eslint . --report-unused-disable-directives", "eslint . 2>&1", "deno fmt --check", "black --check .", "tsc --noEmit && eslint", "eslint src | tee", "eslint . && git diff --exit-code", "eslint . --format stylish", "npx eslint .", "pnpm exec eslint .", "pnpm eslint .", "yarn eslint 'src/**/*.{ts,tsx}'", "./node_modules/.bin/eslint .", "NODE_OPTIONS=--max-old-space-size=8192 eslint .", "cross-env CI=1 eslint .", "cd src && eslint .", "next lint", "biome check .", "eslint \"a|b\" || exit 1", "concurrently \"eslint .\" \"tsc --noEmit\"", "eslint . 2>&1 | tee", "eslint . --format json", "eslint --max-warnings 0 --ext .ts,.tsx src", "prettier --check . && eslint .", "eslint . || true", "yarn run eslint .", "eslint . && tsc --noEmit -p tsconfig.json", "npx --no-install eslint .", "eslint . --fix-dry-run", "eslint . --no-fix"]) assert.deepEqual(checks({ "package.json": scripts({ lint, format: "prettier --check ." }) }), ["npm run lint"], lint);
  for (const lint of ["npm exec tsc --noEmit", "npm exec -s tsc --noEmit", "cross-env CI=1 npm exec tsc --noEmit", "bun exec tsc --noEmit", "yarn exec tsc --noEmit", "bun x eslint .", "npm_config_yes=true npx eslint .", "tsc --noEmit {false,a}", "tsc --noEmit fal{se,}", "next lint --strict", "isort . -- --check", "ruff format . -- --check", "deno fmt . -- --check", "rustfmt src/main.rs -- --check", "black . -- --check", "tsc --noEmit -- --noEmit false", "tsc --noEmit null", "yarn tslint -s ./formatters --format own .", "eslint ''--fix .", "eslint --f''ix .", "eslint {--fix,.}", "eslint {'--fix',.}", "eslint {,.}--fix", "eslint ''{--fix,.}", "tsc --noEmit ''@more.txt", "eslint . --cache-location src/cache.js", "eslint . --cache-location cache/a.ts", "turbo run --filter lint", "markdownlint . --rules ./rules/x.js", "markdownlint . -r ./x.js", "prettier --check . --plugin=./p.js", "stylelint . --custom-syntax ./x.js", "eslint . --parser ./p.js", "go vet -toolexec=./x ./...", "tslint --rules-dir rules .", "tslint -s rules .", "pyright --pythonpath ./x", "eslint '--rulesdir=rules' .", "eslint . '-f' ./x.js", "eslint . --cache-location src/a.js", "tsc --noEmit --noEmit false", "tsc --noEmit --noemit 'false'", "tsc --noEmit @more.txt", "tsc -b --noEmit", "concurrently --teardown=\"node x.js\" \"eslint .\"", "npm run lint --workspace=a --workspace=b", "npm run lint --if-present --workspaces", "npm run lint --workspaces=true", "npm run lint --include-workspace-root --workspaces", "npm run lint -C a", "npm run one -- --rulesdir=./rules", "npm run one -- -f ./f.js", "yarn one --fix", "npm run types -- --noEmit false", "npm run again -- x", "NODE_OPTIONS='--require ./scripts/patch.cjs' eslint .", "cross-env NODE_OPTIONS=--import=./x.mjs eslint .", "PATH=./bin eslint .", "RUSTC_WRAPPER=./x.sh cargo check", "go vet -vettool=./bin/x ./...", "eslint . --rulesdir rules", "eslint . -f ./format.js", "eslint . --format=tools/format.cjs", "cargo clippy --config build.rustc-wrapper='x.sh'", "RUSTFLAGS='-C linker=./x' cargo check", "bunx eslint .", "pyright --createstub requests", "mypy . --html-report out", "mypy . --junit-xml r.xml", "mypy . --junit-xml=r.xml", "ruff check --no-fix --add-noqa", "markdownlint -qf .", "cspell init", "eslint . -o out.json", "eslint . --output-file out.json", "eslint . | tee out.txt", "eslint . && git commit -am x", "eslint . && git push", "npm publish", "sort-package-json", "tsc --noEmit=false", "tsc --noEmit --watch", "eslint . && npm run migrate", "perl -pi -e s/a/b/ x.js", "perl -p -i -e s/a/b/ x.js", "sed -i.bak s/a/b/ x.js", "sed -E -i s/a/b/ x.js", "gsed -i s x", "awk -i inplace x f", "rimraf dist && tsc --noEmit", "truncate -s 0 f", "find . -delete", "graphql-codegen && tsc --noEmit", "npm install && eslint .", "npm ci && eslint .", "/bin/rm -rf dist && eslint .", "(rm -rf dist); eslint .", "sh -c 'rm -rf dist'", "mkdirp x && eslint .", "npx prisma generate && eslint .", "npx some-tool", "node scripts/lint.mjs", "./lint.sh", "next build", "biome migrate", "concurrently \"eslint .\" \"node x\"", "pnpm dlx x", "npm x y", "eslint . & node x.js", "eslint $(node x.js)", "eslint `node x.js`", "concurrently ./x.sh", "lerna exec -- node x.js", "echo a; node x.js", "tsc --noEmit | node x.js", "cd web && npm run lint", "cd web && yarn lint", "bun run scripts/lint.ts", "bun run x.ts && tsc --noEmit", "yarn run vue-cli-service lint", "yarn run webpack", "wireit", "moon run :lint", "nx sync && eslint .", "nx generate x", "lerna bootstrap", "rush install", "turbo prune web", "markdownlint -f .", "golangci-lint fmt", "prettier -lw .", "madge --image g.svg src", "mypy --install-types .", "eslint . 1>r.txt", "eslint . -f json >\"r.json\"", "attw --pack", "eslint . --cache-location x --fix", "eslint $FLAGS .", "eslint .\nnode x.js", "npm run nothing", "npm exec -c 'rm x'", "npx -c 'rm x'", "npx eslint@8 .", "git -c alias.x=!sh x", "yarn", "npm test", "turbo run none", ""]) assert.deepEqual(checks({ "package.json": scripts({ lint, one: "eslint .", types: "tsc --noEmit", again: "npm run again -- y" }) }), ["npm run one", "npm run types"], JSON.stringify(lint));
  // The program or the manager's own command runs, not the script of that name.
  for (const [lint, more] of [["pnpm -s exec tsc -p .", { tsc: "tsc --noEmit" }], ["yarn --silent exec tsc", { tsc: "tsc --noEmit" }], ["pnpm install", { install: "eslint ." }], ["yarn upgrade", { upgrade: "eslint ." }], ["bun test", { test: "eslint ." }], ["bun build src", { build: "eslint" }], ["pnpm publish", { publish: "eslint ." }]]) assert.ok(!checks({ "package.json": scripts({ lint, ...more }) }).includes("npm run lint"), lint);
  assert.deepEqual(checks({ "package.json": scripts({ lint: "pnpm run build && yarn format", build: "eslint .", format: "prettier --check ." }) }), ["npm run lint"]);
  const began = performance.now();
  checks({ "package.json": scripts({ lint: `RUSTFLAGS='${"-D-a".repeat(2000)}!' cargo check` }) });
  assert.ok(performance.now() - began < 500, "a long setting is read at once");
  const held = (s) => notStarted({ paths: ["package.json"], text: () => scripts(s) });
  assert.deepEqual([held({ lint: "node lint.mjs", typecheck: "tsc --noEmit" }), held({ lint: "eslint ." }), held({ lint: "npm run gen && eslint .", gen: "graphql-codegen" })], [["lint"], [], ["lint"]], "one that is not started is named");
  assert.deepEqual([held({ typecheck: "node gen.js && tsc --noEmit", "type-check": "tsc --noEmit" }), held({ "check-types": "node a", tsc: "tsc -b" })], [["typecheck"], ["check-types", "tsc"]], "each of them, also beside one that is");
  // One that is run in the other packages is as good as theirs.
  for (const lint of ["turbo run lint --filter web", "nx run-many -t lint --parallel=3", "nx affected --base=main -t lint", "pnpm run -r lint", "pnpm -r --parallel run lint", "turbo run lint", "npx turbo lint --continue", "nx run-many -t lint", "pnpm --filter x lint", "yarn workspaces run lint", "yarn workspaces foreach -A run lint", "npm run lint -w x", "npm run lint --workspaces", "pnpm -r lint", "lerna run lint"]) for (const [theirs, got] of [["eslint --fix .", []], ["eslint .", ["npm run lint"]]]) assert.deepEqual(checks({ "package.json": scripts({ lint }), "apps/x/package.json": scripts({ lint: theirs }) }), got, `${lint}: ${theirs}`);
  // What runs with it, and what it starts by name.
  for (const more of [{ prelint: "prettier -w ." }, { postlint: "node x && rm -r y" }, { lint: "npm run one", one: "run-s two", two: "eslint --fix" }, { lint: "run-p 'check:*'", "check:a": "eslint --fix" }, { lint: "run-s lint:{js,css}", "lint:js": "eslint --fix ." }, { lint: "npm-run-all 'lint:!(fix)'", "lint:js": "eslint --fix ." }, { lint: 'pnpm run "/^lint:.*/"', "lint:js": "eslint --fix ." }, { lint: "npm run one -- --fix", one: "eslint ." }, { lint: "concurrently npm:lint:*", "lint:js": "eslint --fix ." }, { lint: "yarn eslint .", eslint: "eslint --fix" }]) assert.deepEqual(checks({ "package.json": scripts({ lint: "eslint", ...more }) }), more.one === "eslint ." ? ["npm run one"] : [], JSON.stringify(more));
  for (const more of [{ prelint: "echo start" }, { lint: "npm run one", one: "run-s two", two: "eslint ." }, { lint: "run-p 'check:*'", "check:a": "eslint .", "check:b": "tsc --noEmit" }, { lint: "npm run format:check && yarn one", "format:check": "prettier --check .", one: "stylelint '**/*.css'" }, { lint: "concurrently -n a,b npm:one \"eslint .\"", one: "eslint ." }]) assert.deepEqual(checks({ "package.json": scripts({ lint: "eslint", ...more }) }), ["npm run lint"], JSON.stringify(more));
  const inWeb = (theirs) => checks({ "package.json": scripts({ lint: "cd web && npm run lint" }), "web/package.json": scripts({ lint: theirs }) });
  assert.deepEqual([inWeb("eslint --fix ."), inWeb("eslint .")], [[], []], "after cd a name means another package's script");
  assert.deepEqual(checks({ "package.json": scripts({ lint: "npm run lint" }) }), ["npm run lint"], "one that names itself");
  assert.deepEqual(checks({ "package.json": scripts({ typecheck: "tsc" }), "tsconfig.json": "" }), ["npx tsc --noEmit"]);
});

test("every test is not every test while those in a browser did not run", async (t) => {
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const kept = mkdtempSync(join(tmpdir(), "odin-kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  const spec = { "package.json": '{"devDependencies":{"@playwright/test":"1"}}', "e2e/pay.spec.ts": 'import { test } from "@playwright/test";\ntest("pays", () => {});\n' };
  const root = work(t, { ...REPO, ...spec }, { "pay.mjs": "export const charge = (n) => n + n;\n" });
  const o = odin({ tests: [CHARGES] });
  const r = await run({ what: "test", root, project: "shop", repo: "app", all: true }, { env: { ...own, VILIHA_FAST_LOOP_DIR: kept }, ...o.deps });
  assert.deepEqual([r.ran, r.apart, o.heard.at(-1).body.all], [2, ["npx playwright test e2e/pay.spec.ts"], false], JSON.stringify(r));
  assert.match(told(r), /every test but those in a browser\).*Not run here, it needs a browser/s);
});

test("a command is started by its own argument list, and only a known tool is", () => {
  assert.deepEqual(argv("(cd 'my web' && npx vitest run 'a b.test.ts' 'it'\\''s.test.ts' '$(touch x).test.ts')"), { dir: "my web", args: ["npx", "vitest", "run", "a b.test.ts", "it's.test.ts", "$(touch x).test.ts"] });
  assert.deepEqual(argv("cargo test -p pay --lib -- charges"), { dir: "", args: ["cargo", "test", "-p", "pay", "--lib", "--", "charges"] });
  for (const line of ["sh -c ls", "curl x", "", "/bin/sh"]) assert.throws(() => argv(line), /is not a build or test tool/);
  assert.deepEqual([...PROGRAMS], ["bun", "cargo", "go", "mypy", "node", "npm", "npx", "pnpm", "pytest", "ruff", "yarn"]);
});

test("go test -json is read, and a package that did not build is told", () => {
  const e = (Action, Test) => JSON.stringify({ Action, Package: "acme/pay", Test });
  assert.deepEqual(endedOf([e("pass", "TestA"), e("fail", "TestB"), e("fail")].join("\n"), {}, []), { ran: 2, failed: [{ file: "acme/pay", name: "TestB" }], passed: [{ file: "acme/pay", name: "TestA" }], said: new Set(["TestA", "TestB"]) });
  assert.equal(endedOf(e("fail"), {}, []).broken, true);
});

test("what is told of an output is short", () => {
  const long = Array.from({ length: 200 }, (_, i) => `error ${i} ${"x".repeat(400)}`).join("\n");
  assert.deepEqual([wrong(long).length, wrong(long)[0].length], [30, 303]);
  assert.deepEqual(wrong("fine\n\u001b[31merror[E0308]\u001b[0m: mismatched\nfine"), ["error[E0308]: mismatched"]);
  assert.throws(() => parseArgs(["--all"]), /check or test/);
});

const A = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { charge } from "./pay.mjs";\ntest("charges", () => assert.equal(charge(2), 4));\n';
const B = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { sends } from "./mail.mjs";\ntest("sends", () => assert.ok(sends()));\n';
const REPO = { "pay.mjs": "export const charge = (n) => n * 2;\n", "mail.mjs": "export const sends = () => true;\n", "pay.test.mjs": A, "mail.test.mjs": B };

/** ODIN's answers: the pick, then what is said of the run. */
function odin(pick) {
  const heard = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    heard.push({ path: new URL(url).pathname, body });
    const say = url.endsWith("/run") ? { runs: 1, missed: [], say: "" } : { mapped: true, pick: "p1", whole: false, packages: [], tests: [], counts: { picked: 1, all: 2 }, say: "ODIN is watching.", ...pick };
    return new Response(JSON.stringify(say), { status: 200 });
  };
  return { heard, deps: { fetchImpl, auth: "t" } };
}
const CHARGES = { file: "pay.test.mjs", name: "charges", why: "it uses charge" };

test("one command runs what the change reaches, what failed before comes first, and the output stays here", async (t) => {
  const root = work(t, REPO, { "pay.mjs": "export const charge = (n) => n * 3;\n" });
  const kept = mkdtempSync(join(tmpdir(), "odin-kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  // Inside `node --test` a second one would report to the first.
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const env = { ...own, VILIHA_FAST_LOOP_DIR: kept };
  const opts = { what: "test", root, project: "shop", repo: "app" };

  const first = odin({ tests: [CHARGES] });
  let r = await run(opts, { env, ...first.deps });
  assert.deepEqual([r.ok, r.ran, r.failed], [false, 1, [{ file: "pay.test.mjs", name: "charges" }]], JSON.stringify(r));
  assert.match(told(r), /1 tests ran \(reached by the change, 1 of 2\), 1 failed/);
  const report = first.heard.at(-1);
  assert.deepEqual([report.path, report.body.all, report.body.failed], ["/v1/projects/shop/map/tests/run", false, [{ file: "pay.test.mjs", name: "charges" }]]);
  assert.ok(!JSON.stringify(first.heard).includes("strictEqual") && !JSON.stringify(first.heard).includes("n * 3"), "no output and no source is sent");
  const log = join(kept, readdirSync(kept)[0], "test.log");
  assert.equal(r.log, log);
  assert.equal(statSync(log).mode & 0o777, 0o600);
  assert.match(readFileSync(log, "utf8"), /not ok 1 - charges/);

  // Still failing: ODIN is not asked, and nothing else runs.
  const second = odin({ tests: [CHARGES] });
  r = await run(opts, { env, ...second.deps });
  assert.deepEqual([r.step, r.failed.length, second.heard.length], ["failed before", 1, 0]);

  // The one that failed is skipped now: that is no failure, and the check goes on.
  write(root, { "pay.test.mjs": REPO["pay.test.mjs"].replace('test("charges"', 'test.skip("charges"') });
  const skipped = odin({ tests: [CHARGES] });
  r = await run(opts, { env, ...skipped.deps });
  assert.notEqual(r.step, "failed before");
  assert.ok(skipped.heard.length > 0, "ODIN is asked");
  write(root, { "pay.test.mjs": REPO["pay.test.mjs"] });

  // Put right, with every test after the picked ones.
  write(root, { "pay.mjs": "export const charge = (n) => n + n;\n" });
  const third = odin({ tests: [CHARGES] });
  r = await run({ ...opts, all: true }, { env, ...third.deps });
  assert.deepEqual([r.ok, r.ran, r.step], [true, 2, "every test"], JSON.stringify(r));
  assert.deepEqual([third.heard.at(-1).body.all, third.heard.at(-1).body.passed.length], [true, 2]);

  // ODIN away: every test runs, and it says so.
  r = await run(opts, { env, auth: "t", fetchImpl: async () => { throw new Error("away"); } });
  assert.deepEqual([r.ok, r.ran], [true, 2]);
  assert.match(r.say, /could not be reached.*every test was run/);
});

test("with --offline nothing is sent, whatever project the machine works in, and every test runs", async (t) => {
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const root = work(t, REPO, { "pay.mjs": "export const charge = (n) => n + n;\n" });
  const kept = mkdtempSync(join(tmpdir(), "odin-kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  const heard = odin({ tests: [CHARGES] });
  const env = { ...own, VILIHA_FAST_LOOP_DIR: kept, VILIHA_PROJECT: "shop" };
  const r = await run({ ...parseArgs(["test", "--offline"]), root }, { env, ...heard.deps });
  assert.deepEqual([r.ok, r.ran, heard.heard.length], [true, 2, 0], JSON.stringify(r));
  assert.match(r.say, /nothing was sent.*every test was run/);
});

test("with --all, a picked test that fails holds the others back, and it says so", async (t) => {
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const root = work(t, REPO, { "pay.mjs": "export const charge = (n) => n * 3;\n" });
  const kept = mkdtempSync(join(tmpdir(), "odin-kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  const r = await run({ what: "test", all: true, root, project: "shop", repo: "app" }, { env: { ...own, VILIHA_FAST_LOOP_DIR: kept }, ...odin({ tests: [CHARGES] }).deps });
  assert.deepEqual([r.ok, r.ran, r.step], [false, 1, "reached by the change; the others wait until these pass"]);
});

test("a run of nothing, and a file no tool is known for, are not called good", async (t) => {
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const kept = mkdtempSync(join(tmpdir(), "odin-kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  const env = { ...own, VILIHA_FAST_LOOP_DIR: kept };
  const go = (root, answer) => run({ what: "test", root, project: "shop", repo: "app" }, { env, ...odin(answer).deps });
  const other = 'import { it } from "some-tool";\nit("runs", () => {});\n';
  const root = work(t, { ...REPO, "x.test.mjs": other }, { "pay.mjs": "export const charge = (n) => n + n;\n" });
  let r = await go(root, { whole: true });
  assert.deepEqual([r.ok, r.ran, r.unknown], [false, 2, ["x.test.mjs"]], JSON.stringify(r));
  assert.match(told(r), /Not run, no test tool is known for: x\.test\.mjs/);
  // The tool begins and ends well, and no test of the file ran.
  const none = work(t, { "pay.mjs": REPO["pay.mjs"], "pay.test.mjs": 'import { test } from "node:test";\ntest("charges", { skip: true }, () => {});\n' }, { "pay.mjs": "export const charge = (n) => n + n;\n" });
  r = await go(none, { tests: [CHARGES] });
  assert.deepEqual([r.ok, r.ran], [false, 0], JSON.stringify(r));
  assert.match(told(r), /did not finish, or ran no test: node --test pay\.test\.mjs/);
});

/** Does what Vitest 5 does with its results: into the file it is given, else into the repository, and says only where. */
const VITEST = `#!/usr/bin/env node
const { mkdirSync, writeFileSync, readFileSync } = require("node:fs");
const { join, dirname } = require("node:path");
const to = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13) ?? join(process.cwd(), ".vitest/json/output.json");
mkdirSync(dirname(to), { recursive: true });
const failed = readFileSync("pay.mjs", "utf8").includes("* 3");
const one = { ancestorTitles: ["pay"], title: "charges", status: failed ? "failed" : "passed", failureMessages: failed ? ["TypeError: 6 is not 4\\nExpected: 4\\n    at /r/pay.test.mjs:3:1"] : [] };
writeFileSync(to, JSON.stringify({ numTotalTests: 1, success: !failed, testResults: [{ name: join(process.cwd(), "pay.test.mjs"), status: one.status, message: "", assertionResults: [one] }] }));
console.log("JSON report written to " + to);
process.exitCode = failed ? 1 : 0;
`;

test("a tool that writes its results to a file is read from there, says why, and leaves nothing behind", { skip: process.platform === "win32" }, async (t) => {
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const kept = mkdtempSync(join(tmpdir(), "odin kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  const files = { "package.json": '{"devDependencies":{"vitest":"5"}}', ".gitignore": "node_modules\n", "pay.mjs": REPO["pay.mjs"], "pay.test.mjs": 'import { describe, test, expect } from "vitest";\nimport { charge } from "./pay.mjs";\ndescribe("pay", () => {\n  test("charges", () => expect(charge(2)).toBe(4));\n});\n' };
  const root = work(t, files, { "pay.mjs": "export const charge = (n) => n * 3;\n", "node_modules/.bin/vitest": VITEST });
  chmodSync(join(root, "node_modules/.bin/vitest"), 0o755);
  const go = (o) => run({ what: "test", root, project: "shop", repo: "app" }, { env: { ...own, VILIHA_FAST_LOOP_DIR: kept }, ...o.deps });
  const pick = { tests: [{ file: "pay.test.mjs", name: "pay > charges", why: "it uses charge" }] };
  const first = odin(pick);
  let r = await go(first);
  assert.deepEqual([r.ok, r.ran, r.broken, r.failed, r.wrong], [false, 1, [], [{ file: "pay.test.mjs", name: "pay > charges" }], ["charges: TypeError: 6 is not 4 Expected: 4"]], JSON.stringify(r));
  assert.deepEqual(first.heard.at(-1).body.failed, r.failed, "ODIN hears of the run");
  assert.ok(!JSON.stringify(first.heard).includes("TypeError"), "and not why it failed");
  assert.deepEqual([existsSync(join(root, ".vitest")), readdirSync(join(kept, readdirSync(kept)[0])).sort()], [false, ["failed.json", "test.log"]]);
  write(root, { "pay.mjs": "export const charge = (n) => n + n;\n" });
  r = await go(odin(pick));
  assert.deepEqual([r.ok, r.ran, r.wrong], [true, 1, undefined], JSON.stringify(r));
});

test("a picked test of Go that never ran is named, and a run of none is not called good (ODIN-1151)", { skip: process.platform === "win32" }, async (t) => {
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const kept = mkdtempSync(join(tmpdir(), "odin-kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  const one = (name) => `func ${name}(t *testing.T) { F() }\n`;
  const root = work(t, { "go.mod": "module a\n", ".gitignore": "bin\n", "c/a.go": "package c\n\nfunc F() int { return 1 }\n", "c/a_test.go": `package c\n\nimport "testing"\n\n${one("TestA")}${one("TestB")}${one("TestC")}` }, { "c/a.go": "package c\n\nfunc F() int { return 2 }\n" });
  const go = async (events) => {
    write(root, { "bin/go": `#!/bin/sh\ncat <<'END'\n${events.map(([Action, Test]) => JSON.stringify({ Action, Package: "a/c", Test })).join("\n")}\nEND\n` });
    chmodSync(join(root, "bin/go"), 0o755);
    const r = await run({ what: "test", root, project: "shop", repo: "app" }, { env: { ...own, PATH: `${join(root, "bin")}:${process.env.PATH}`, VILIHA_FAST_LOOP_DIR: kept }, ...odin({ tests: ["TestA", "TestB"].map((name) => ({ file: "c/a_test.go", name, why: "it uses F" })) }).deps });
    return [r.ok, r.ran, r.unseen, r.broken.length];
  };
  assert.deepEqual(await go([["run", "TestA"], ["pass", "TestA"], ["run", "TestB"], ["pass", "TestB"], ["pass"]]), [true, 2, undefined, 0]);
  // Named, and no failure: the same as for a test of Rust that is not built here.
  assert.deepEqual(await go([["run", "TestA"], ["pass", "TestA"], ["pass"]]), [true, 1, ["TestB"], 0]);
  assert.deepEqual(await go([["run", "TestA"], ["skip", "TestA"], ["run", "TestB"], ["skip", "TestB"], ["pass"]]), [true, 0, undefined, 0], "they skip themselves");
  assert.deepEqual(await go([["pass"]]), [false, 0, ["TestA", "TestB"], 1]);
  assert.deepEqual(await go([["run", "TestA"], ["pass", "TestA"], ["run", "TestB"]]), [false, 1, undefined, 1]);
});

test("a started tool sees none of ODIN's sign-ins, and Windows starts npm through node", () => {
  const env = cleanEnv({ PATH: "/bin", ODIN_ID_TOKEN: "x", VILIHA_TOKEN: "y" });
  assert.deepEqual([env.PATH, env.ODIN_ID_TOKEN, env.VILIHA_TOKEN, env.npm_config_yes], ["/bin", undefined, undefined, "false"]);
  const win = startable(["npx", "vitest", "run"], { platform: "win32", node: "/n/node.exe" });
  assert.deepEqual(win, ["/n/node.exe", join("/n", "node_modules", "npm", "bin", "npx-cli.js"), "vitest", "run"]);
  assert.deepEqual(startable(["cargo", "test"], { platform: "win32" }), ["cargo", "test"]);
  assert.deepEqual(startable(["npx", "x"], { platform: "linux" }), ["npx", "x"]);
});

test("a check stops at the first command that finds something", async (t) => {
  const root = work(t, { "package.json": '{"scripts":{"typecheck":"echo error: no such type; exit 2","lint":"echo never"}}' }, {});
  const env = { ...process.env, VILIHA_FAST_LOOP_DIR: join(root, ".kept") };
  const r = await run({ what: "check", root }, { env });
  assert.deepEqual([r.ok, r.stopped_at, r.commands.length], [false, "npm run typecheck", 1]);
  assert.match(told(r), /error: no such type/);
  assert.ok(!readFileSync(r.log, "utf8").includes("echo never"));
});

/** Stands where `npx` would: it finds one error wherever it is asked. */
function fakeNpx(t) {
  const bin = mkdtempSync(join(tmpdir(), "odin-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, "npx"), "#!/bin/sh\necho \"use.ts(1,2): error TS2551: No tota. Did you mean 'total'?\"\nexit 2\n");
  chmodSync(join(bin, "npx"), 0o755);
  const { ODIN_ID_TOKEN: _i, CI: _c, ...own } = process.env;
  return { ...own, PATH: `${bin}:${process.env.PATH}`, VILIHA_FAST_LOOP_DIR: join(bin, "kept") };
}

test("an error is told with its file, line and the tool's fix, and types a change cannot reach are left out and named (ODIN-1150)", { skip: process.platform === "win32" }, async (t) => {
  const env = fakeNpx(t);
  const two = { "a/package.json": "{}", "a/tsconfig.json": "{}", "a/one.ts": "export const a = 1;\n", "b/package.json": "{}", "b/tsconfig.json": "{}", "b/use.ts": "export const b = 1;\n" };
  const now = { "b/use.ts": "export const b = 2;\n" };
  const r = await run({ what: "check", root: work(t, two, now) }, { env });
  assert.deepEqual([r.ok, r.commands, r.not_reached], [false, ["(cd b && npx tsc --noEmit)"], ["(cd a && npx tsc --noEmit)"]], JSON.stringify(r));
  assert.deepEqual(r.problems, [{ file: "b/use.ts", line: 1, message: "No tota. Did you mean 'total'?", rule: "TS2551", fix: { what: "write total", sure: false } }]);
  assert.match(told(r), /b\/use\.ts:1: No tota\. Did you mean 'total'\? \(TS2551\)\n {4}fix, only suggested: write total/);
  // With --all, and in a pipeline, each is asked.
  for (const [opts, more] of [[{ all: true }, {}], [{}, { CI: "true" }]]) {
    const all = await run({ what: "check", root: work(t, two, now), ...opts }, { env: { ...env, ...more } });
    assert.deepEqual([all.stopped_at, all.not_reached], ["(cd a && npx tsc --noEmit)", undefined]);
  }
  const none = await run({ what: "check", root: work(t, two, { "a/README.md": "x" }) }, { env });
  assert.deepEqual([none.ok, none.commands, none.not_reached.length], [true, [], 2]);
  assert.match(told(none), /Nothing here has to be checked for this change/);
  // On the main branch only the last of several commits is seen, unless it is said where the change began.
  const root = work(t, two, {});
  for (const file of ["a/one.ts", "b/use.ts"]) {
    write(root, { [file]: "export const c = 3;\n" });
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "-c", "user.name=a", "-c", "user.email=a@b.example", "commit", "-qm", file]);
  }
  const last = await run({ what: "check", root }, { env });
  assert.deepEqual([last.stopped_at, last.not_reached], ["(cd a && npx tsc --noEmit)", undefined]);
  const since = await run({ what: "check", root, base: "HEAD~1" }, { env });
  assert.deepEqual(since.not_reached, ["(cd a && npx tsc --noEmit)"]);
});

test("a build that failed is told beside a warning", { skip: process.platform === "win32" }, async (t) => {
  const env = fakeNpx(t);
  const bin = env.PATH.split(":")[0];
  const warning = JSON.stringify({ reason: "compiler-message", message: { level: "warning", message: "unused", rendered: "warning: unused\n", spans: [] } });
  writeFileSync(join(bin, "cargo"), `#!/bin/sh\necho '${warning}'\necho "error: failed to run custom build command for x-sys" >&2\nexit 101\n`);
  chmodSync(join(bin, "cargo"), 0o755);
  const r = await run({ what: "check", root: work(t, { "Cargo.toml": '[package]\nname = "x"\n' }, {}) }, { env });
  assert.equal(r.ok, false);
  assert.match(told(r), /failed to run custom build command/);
});

const FROM_CI = { ODIN_ID_TOKEN: "t", ODIN_COMPANY: "acme", ODIN_REPOSITORY: "app" };
test("a pipeline runs a few of the tests that were not picked, and one that fails is reported with the pick (ODIN-1150)", async (t) => {
  const { NODE_TEST_CONTEXT: _, ...own } = process.env;
  const kept = mkdtempSync(join(tmpdir(), "odin-kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  // The change breaks a test ODIN did not name.
  const go = async (more, extra = {}) => {
    const root = work(t, { ...REPO, ...extra }, { "pay.mjs": "export const charge = (n) => n + n;\n", "mail.mjs": "export const sends = () => false;\n" });
    const o = odin({ tests: [CHARGES] });
    const r = await run({ what: "test", root, project: "shop", repo: "app" }, { env: { ...own, ...more, VILIHA_FAST_LOOP_DIR: kept }, ...o.deps });
    return { r, ran: o.heard.map((h) => h.body.ran).find(Boolean) ?? o.heard.at(-1).body };
  };
  const { r, ran } = await go(FROM_CI);
  assert.deepEqual([r.ok, r.sample, r.failed], [false, { asked: 1, failed: 1 }, [{ file: "mail.test.mjs", name: "sends" }]], JSON.stringify(r));
  assert.deepEqual([ran.pick, ran.failed, ran.sampled], ["p1", r.failed, r.failed]);
  assert.match(told(r), /A sample of 1 tests that were not picked ran, too: 1 failed\./);
  // Off with the setting, and outside a pipeline.
  assert.deepEqual([(await go(FROM_CI, { "odin-tests.json": '{"sample":0}' })).r.sample, (await go({})).r.sample], [undefined, undefined]);
});

test("the sample is the same for the same pick, never holds a picked test, and is no larger than asked", () => {
  const tests = Array.from({ length: 40 }, (_, i) => ({ file: `${i % 2 ? "web" : "api"}/${i}.test.mjs`, name: `t${i}` }));
  const of = (pick, more = {}) => sampleOf(tests, { picked: tests.slice(0, 5), pick, most: 10, ...more }).map((x) => x.name);
  assert.equal(of("p1").length, 10);
  assert.deepEqual(of("p1"), of("p1"));
  assert.notDeepEqual(of("p1"), of("p2"));
  assert.ok(!of("p1", { most: 50 }).some((n) => tests.slice(0, 5).some((x) => x.name === n)));
  assert.ok(sampleOf(tests, { picked: [], packages: ["web"], pick: "p", most: 50 }).every((x) => x.file.startsWith("api/")), "a package that ran whole has none left");
  assert.deepEqual(sampleOf(tests, { picked: [], pick: "p", most: 5 }, () => false), []);
});

test("with \"reads\", a test that passed is left out only where ODIN names it, until a file it read changes (ODIN-1150)", { skip: Number(process.versions.node.split(".")[0]) < 24 }, async (t) => {
  const { NODE_TEST_CONTEXT: _, ODIN_ID_TOKEN: _i, ...own } = process.env;
  const kept = mkdtempSync(join(tmpdir(), "odin-kept-"));
  t.after(() => rmSync(kept, { recursive: true, force: true }));
  const reading = 'import { test } from "node:test";\nimport { readFileSync } from "node:fs";\ntest("prices", () => { JSON.parse(readFileSync("price.json", "utf8")); });\n';
  const files = { ...REPO, "price.json": "{}", "price.test.mjs": reading, "odin-tests.json": '{"reads":true}' };
  const root = work(t, files, { "pay.mjs": "export const charge = (n) => n + n;\n" });
  const PRICES = { file: "price.test.mjs", name: "prices", why: "it uses charge" };
  const go = async (by_reads, changed = false) => {
    await new Promise((done) => setTimeout(done, 30));
    const o = odin({ tests: [CHARGES, PRICES], ...(by_reads ? { by_reads } : {}) });
    const r = await run({ what: "test", root, project: "shop", repo: "app" }, { env: { ...own, VILIHA_FAST_LOOP_DIR: kept }, ...o.deps });
    // A changed file is named as every changed one is; that a test read it is not.
    assert.equal(JSON.stringify(o.heard).includes("price.json"), changed);
    return [r.ok, r.ran, r.read_the_same];
  };
  const named = [{ file: "price.test.mjs", name: "prices", print: "p1", passed: true }];
  assert.deepEqual(await go(named), [true, 2, undefined], "nothing is kept yet");
  assert.deepEqual(await go(), [true, 2, undefined], "ODIN does not name it");
  assert.deepEqual(await go(), [true, 2, undefined], "nothing says which code it passed on, so its receipt goes");
  assert.deepEqual(await go(named), [true, 2, undefined]);
  for (const other of [{ print: "p2" }, { passed: false }]) {
    assert.deepEqual(await go([{ ...named[0], ...other }]), [true, 2, undefined], JSON.stringify(other));
    await go(named);
  }
  assert.deepEqual(await go(named), [true, 1, 1]);
  write(root, { "price.json": '{"n":1}' });
  assert.deepEqual(await go(named, true), [true, 2, undefined]);
});

test("a package.json that holds no object stops nothing", () => {
  for (const text of ["null", "1", '"x"', "[]", "{"]) assert.deepEqual(checksOf({ paths: ["package.json", "tsconfig.json"], text: () => text }), ["npx tsc --noEmit"], text);
});

test("one script that stands for all checks is run, and what it starts is not asked for again (ODIN-1168)", () => {
  const scripts = (s) => JSON.stringify({ scripts: s });
  assert.deepEqual(checks({ "package.json": scripts({ check: "turbo run check" }), "pnpm-lock.yaml": "", "apps/x/package.json": scripts({ check: "tsc --noEmit && eslint ." }) }), ["pnpm run check"]);
  assert.deepEqual(checks({ "package.json": scripts({ check: "npm run lint && npm run typecheck", lint: "eslint .", typecheck: "tsc --noEmit" }) }), ["npm run check"]);
  assert.deepEqual(checks({ "package.json": scripts({ verify: "eslint .", lint: "eslint src" }) }), ["npm run lint", "npm run verify"]);
  const builds = { "package.json": scripts({ check: "npm run build", build: "vite build" }) };
  assert.deepEqual(checks(builds), []);
  assert.deepEqual(notStarted({ paths: Object.keys(builds), text: (p) => builds[p] ?? "" }), ["check"]);
});

test("a script counts as run only where it is started in the same package (ODIN-1168)", () => {
  const of = (s) => checks({ "package.json": JSON.stringify({ scripts: s }) });
  for (const check of ["turbo run lint --filter=web", "prettier --check lint", "pnpm -r lint"]) assert.deepEqual(of({ lint: "eslint .", check }), ["npm run lint", "npm run check"], check);
  for (const check of ["npm run lint", "run-s 'li*'", "concurrently npm:lint", "concurrently 'npm:li*' 'prettier --check .'", 'concurrently "npm run lint" "prettier --check ."', "CI=1 pnpm lint"]) assert.deepEqual(of({ lint: "eslint .", check }), ["npm run check"], check);
});

test("whatever leads to types or lint is run, whatever it is called, and a check that did not run covers nothing (ODIN-1168)", () => {
  const of = (s) => ({ "package.json": JSON.stringify({ scripts: s }), "apps/web/package.json": '{"name":"web","scripts":{"typecheck":"tsc --noEmit"}}', "apps/web/tsconfig.json": "{}" });
  const left = (files) => leftOut({ paths: Object.keys(files), text: (p) => files[p] ?? "" });
  for (const name of ["check-all", "ci", "quality"]) assert.deepEqual([checks(of({ [name]: "turbo run typecheck" })), left(of({ [name]: "turbo run typecheck" }))], [[`npm run ${name}`], []], name);
  assert.deepEqual(checks(of({ lint: "eslint .", "lint:js": "eslint src", quality: "npm run lint && turbo run typecheck", prequality: "turbo run typecheck" })), ["npm run lint:js", "npm run quality"], "nothing twice");
  const two = of({ check: "eslint .", verify: "tsc --noEmit -p apps/web" });
  assert.deepEqual([checks(two), left(two)], [["npm run check", "npm run verify"], []]);
  assert.deepEqual(left(of({ typecheck: "node gen.js && tsc --noEmit -p apps/web" })), ["apps/web"], "one that is not started looked at nothing");
});

test("each script for types or lint is run or named, and only a plain name is started (ODIN-1168)", () => {
  const of = (s, more = {}) => ({ "package.json": JSON.stringify({ scripts: s }), ...more });
  const both = (s, more) => [checks(of(s, more)), notStarted({ paths: Object.keys(of(s, more)), text: (p) => of(s, more)[p] ?? "" })];
  assert.deepEqual(both({ "types:web": "tsc --noEmit -p web", "types:api": "tsc --noEmit -p api" }), [["npm run types:web", "npm run types:api"], []]);
  assert.deepEqual(both({ check: "cd web && eslint .", "lint:root": "eslint ." }), [["npm run check", "npm run lint:root"], []], "the same words in another folder are another check");
  assert.deepEqual(both({ lint: "eslint .", types: "node gen.js && tsc --noEmit -p web", "lint:fix": "eslint . --fix", build: "tsc && vite build", dev: "tsc --noEmit --watch" }), [["npm run lint"], ["types"]]);
  for (const name of ["deploy types", "--script-shell=./evil.sh lint2", "/.*/"]) assert.deepEqual(both({ deploy: "./deploy.sh", [name]: "tsc --noEmit" }, { "pnpm-lock.yaml": "" }), [[], [JSON.stringify(name)]], name);
  for (const ci of ["pnpm -F web install && eslint .", "pnpm --filter web install", "pnpm --filter run install", "pnpm -r publish", "pnpm -F web clean-install", "yarn workspace web focus", "yarn workspace run install"]) assert.deepEqual(checks(of({ lint: ci }, { "web/package.json": '{"scripts":{"install":"eslint .","publish":"eslint .","clean-install":"eslint .","focus":"eslint ."}}' })), [], ci);
  assert.deepEqual(checks(of({ check: "tsc --noEmit" }, { "tsconfig.json": "{}" })), ["npm run check"], "the compiler is asked once");
  const turbo = { typecheck: "turbo run typecheck" };
  const inside = { "tsconfig.json": "{}", "web/package.json": '{"scripts":{"typecheck":"tsc --noEmit"}}' };
  assert.deepEqual(both({ ...turbo, "types:root": "tsc --noEmit" }, inside), [["npm run typecheck", "npm run types:root"], []], "the top's own types beside the packages'");
  assert.deepEqual(both({ ...turbo, "types:root": "node g && tsc --noEmit" }, inside), [["npm run typecheck"], ["types:root"]]);
  const vue = { "package.json": '{"devDependencies":{"vue-tsc":"3"},"scripts":{"check":"tsc --noEmit && eslint ."}}', "tsconfig.json": "{}", "src/App.vue": "" };
  assert.deepEqual(checks(vue), ["npx vue-tsc --noEmit", "npm run check"], "plain tsc reads no .vue file");
  assert.ok(both({ quality: "tsc -p web" }).flat().includes("quality"), "one that is not known to only look is named");
});

test("a folder's types checked from the top are not told as left out", () => {
  const files = { "package.json": '{"scripts":{"typecheck":"tsc --noEmit -p web && tsc --noEmit -p api/tsconfig.json"}}', "web/package.json": '{"scripts":{"typecheck":"tsc --noEmit"}}', "web/tsconfig.json": "{}", "api/package.json": "{}", "api/tsconfig.json": "{}", "job/package.json": "{}", "job/tsconfig.json": "{}" };
  assert.deepEqual(leftOut({ paths: Object.keys(files), text: (p) => files[p] ?? "" }), ["job (types)"]);
});

test("a crate that a workspace elsewhere names is checked with it, once", () => {
  assert.deepEqual(checks({ "srv/Cargo.toml": '[workspace]\nexclude = ["old"]\nmembers = ["../pay"]\n', "pay/Cargo.toml": "" }), ["(cd srv && cargo check --workspace --all-targets)"]);
  const files = { "srv/Cargo.toml": '[workspace]\nmembers = [\n  "app", # the app\n  "../libs/*",\n]\n', "srv/app/Cargo.toml": "", "libs/pay/Cargo.toml": "", "tools/Cargo.toml": "" };
  assert.deepEqual(checks(files), ["(cd srv && cargo check --workspace --all-targets)", "(cd tools && cargo check --workspace --all-targets)"]);
});

test("the commands can be seen without running one", async (t) => {
  const root = work(t, { "package.json": '{"scripts":{"lint":"eslint ."}}' }, {});
  const r = await run({ what: "check", root, list: true }, { env: process.env });
  assert.deepEqual([r.ok, r.listed], [true, ["npm run lint"]]);
  assert.match(told(r), /nothing was started: npm run lint/);
  assert.throws(() => parseArgs(["test", "--list"]), /unknown/);
});
