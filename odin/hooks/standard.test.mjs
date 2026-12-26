// Run: node --test odin/hooks/
// ODIN-930: what the machine tells ODIN for the engineering standard. Never a file's content.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { answer } from "./gate.mjs";
import { handRolled, markers, stagedDiff, stagesMore } from "./standard.mjs";

const tree = (files) => {
  const root = mkdtempSync(join(tmpdir(), "odin-standard-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
};

test("a commit that stages or commits more than the index is known", () => {
  for (const cmd of ["git add -A && git commit -m x", "git commit -am 'x'", "git commit -a -m x", "git commit --all -m x", "git commit -m x src/a.rs", "git rm a && git commit -m x"]) assert.equal(stagesMore(cmd), true, cmd);
  for (const cmd of ["git commit -m 'add the list'", "git commit -m \"a -a b\" && git push", "git commit -sm x", "git commit --amend --no-edit", "git commit -F msg.txt 2>&1 | tail -2", "git commit -m \"$(cat <<'EOF'\nfeat: it's done, -a \"x\"\nEOF\n)\""]) assert.equal(stagesMore(cmd), false, cmd);
});

test("the diff is named by a hash of the index, with its files and never its content", () => {
  const raw = ":100644 100644 aaa bbb M\0src/a.rs\0:000000 100644 000 ccc A\0b.sql\0";
  const got = stagedDiff("/w", "git commit -m x", () => raw);
  assert.deepEqual([got.files, got.partial, got.digest.length], [["src/a.rs", "b.sql"], false, 64]);
  assert.notEqual(got.digest, stagedDiff("/w", "git commit -m x", () => raw.replace("bbb", "bbc")).digest);
  assert.equal(stagedDiff("/w", "git commit -m x", () => null), null);
});

test("the repository's kind is told by the files around the change", () => {
  const mono = tree({ "package.json": '{"private":true,"workspaces":["apps/*"]}', "apps/web/package.json": "{}", "turbo.json": "{}" });
  assert.deepEqual(markers(join(mono, "apps/web"), mono).filter((m) => m !== "manifest").sort(), ["members", "turbo"]);
  const single = tree({ "package.json": "{}", "pnpm-workspace.yaml": "onlyBuiltDependencies:\n  - sharp\n" });
  assert.deepEqual(markers(single, single), ["manifest"], "a workspace file alone is no monorepo");
  const rust = tree({ "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\n', "infra/main.tf": "" });
  assert.deepEqual(markers(join(rust, "infra"), rust).sort(), ["cargo-workspace", "infra", "manifest"]);
  const record = tree({ "config/project.json": "{}" });
  assert.deepEqual(markers(record, record), ["record"]);
  assert.deepEqual(markers(tree({ "a.txt": "" }), null), []);
});

test("a role written by hand is named, a native dialog and the design system's own files are not", () => {
  const edit = (file, old_string, new_string) => handRolled("Edit", { file_path: file, old_string, new_string });
  assert.equal(edit("/w/app/a.tsx", "<div>", '<div role="dialog"><ul role={"menu"}>'), "dialog,menu");
  assert.equal(edit("/w/app/a.tsx", "", '<dialog role="alertdialog">'), null);
  assert.equal(edit("/w/app/a.tsx", '<div role="menu">', '<div role="menu" className="x">'), null, "it was there before");
  assert.equal(edit("/w/components/ui/menu.tsx", "", '<div role="menu">'), null);
  assert.equal(edit("/w/app/a.rs", "", 'role="menu"'), null);
});

test("a commit sends the staged diff and the sub-agent's id, and a review's words go to the gate", async () => {
  const sent = [];
  const run = (input) =>
    answer({ hook_event_name: "PreToolUse", session_id: "standard-test-no-such-session", cwd: "/w", ...input }, { env: {}, place: () => ({ remote: null, root: null, branch: "feat/x" }), send: async (_, body) => (sent.push(body), { status: 200, body: { decision: "allow" } }), latch: { read: () => null, write() {} }, files: () => [], staged: () => [], diff: () => ({ digest: "d", files: ["a.rs"], partial: false }), cache: { seen: () => false, keep() {} } });
  await run({ tool_name: "Bash", tool_input: { command: "git -C /w commit -m x && git push" }, agent_id: "a1" });
  assert.deepEqual([sent[0].diff.digest, sent[0].agent, sent[0].agents], ["d", "a1", true]);
  await run({ tool_name: "mcp__odin__odin_review_change", tool_input: { change: "standard:d", role: "approve", words: "ok", other: "x" } });
  assert.deepEqual(sent[1].tool_input, { change: "standard:d", role: "approve", words: "ok" });
  assert.equal(sent[1].agent, undefined);
});
