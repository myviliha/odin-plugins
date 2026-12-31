import assert from "node:assert/strict";
import { test } from "node:test";
import { LONGEST_LINE, startedBy } from "./starts.mjs";
import { read } from "./symbols.mjs";

const names = (line) => startedBy(line).found.map((f) => `${f.kind} ${f.name}`);

test("a command line written whole says what it starts (ODIN-1154)", () => {
  assert.deepEqual(names("node dist/cli.js --port 1"), ["file dist/cli.js"]);
  assert.deepEqual(names("npm run build"), ["npm build"]);
  assert.deepEqual(names("npx acme go"), ["bin acme"]);
  assert.deepEqual(names("node ."), ["script ."]);
  assert.equal(startedBy("git status").cut, false);
  for (const line of ["./run.sh", "bash scripts/run.sh --fast", "A=1 sh run", "source ./env.sh"]) assert.equal(startedBy(line).cut, true, line);
  assert.equal(startedBy("bash -c 'echo a'").cut, false);
  // What finds or is handed its code by itself cannot be told; what only looks starts nothing.
  for (const line of ["cat run.sh | sh", "bash", "node --test", "bun test", "deno task go", "node 'test/*.js'", "git -c core.hooksPath=h commit", "git bisect run npm test", "bash run.sh --version", "sh -v", "GIT_EDITOR=./e git commit", "git build", "git -c alias.x='!npm test' x", "git config core.sshCommand ./s", "git clone --template=t a b", "git rebase -i main", "git submodule foreach npm test", "git fetch 'ext::sh -c x'"]) assert.equal(startedBy(line).cut, true, line);
  for (const line of ["node --version", "bash --version", "deno fmt", "git status", "git clean -fdx", "git commit -m 'run the hook'", "bash --help", "git -C /tmp/x -c user.name=a -c commit.gpgsign=false commit -m x", "git config user.email a@b.example", "git init --initial-branch main", "git submodule update --init", "git config --get core.hooksPath"]) assert.deepEqual([startedBy(line).cut, names(line).filter((n) => !n.startsWith("bin"))], [false, []], line);
  assert.deepEqual(names("node --test test/a.test.js"), ["file test/a.test.js"]);
  assert.deepEqual(names("deno run src/a.ts"), ["file src/a.ts"]);
});

test("a starter that is only named as a mock starts nothing, and one that is handed on may start anything", () => {
  const unknown = (line) => read("a.test.ts", `import { execSync, spawn } from "node:child_process";\ntest("a", () => {\n  ${line}\n});\n`).refs.some((r) => r.kind === "module");
  for (const line of ["const m = execSync as jest.Mock;", "const m = spawn as unknown as ReturnType<typeof vi.fn>;", "const m = execSync as unknown as MockInstance;", "const m = vi.mocked(spawn);"]) assert.equal(unknown(line), false, line);
  for (const line of ["run(execSync as Runner);", "run(execSync as Runner, vi.fn());"]) assert.equal(unknown(line), true, line);
});

test("a command line that is too long to read cannot be told, and is never taken for one that starts nothing", () => {
  const long = `node cli.js ${"a".repeat(LONGEST_LINE)}`;
  assert.deepEqual(startedBy(long), { found: [], cut: true, other: false });
});

test("a file with thousands of words the reader looks behind is read in time that grows with it, not faster", () => {
  const cost = (text) => {
    const from = process.cpuUsage();
    read("a.ts", text);
    return process.cpuUsage(from).user / 1000;
  };
  const params = (n) => "export function f(runner: string, environment: any) { return runner; }\n".repeat(n);
  const starts = (n) => `import { spawn } from "node:child_process";\n${'spawn("node", [CLI, b], { cwd: c });\n'.repeat(n)}`;
  cost(params(500));
  // It took 26 s for 8,000 of them, and takes under one; processor time, so a busy machine changes little.
  for (const of of [params, starts]) assert.ok(cost(of(8000)) < 6000, of.name);
});
