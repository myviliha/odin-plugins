// Run: node --test test/ (moved from viliha/odin, ODIN-353). The ODIN plugin's watch (odin/hooks/watch.mjs, T-MON-01): a call that empties a file or cuts
// a tracked file down is a miss, reported with paths and counts and never content; an ordinary edit is not.
import { claudeCode } from "../odin/hooks/agents/claude-code.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { damage, toMiss } from "../odin/hooks/watch.mjs";

const after = (input) => claudeCode.parse({ hook_event_name: "PostToolUse", ...input });

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "viliha-watch-")));
  const g = (...a) => execFileSync("git", ["-C", root, ...a], { stdio: "ignore" });
  g("init", "-q");
  mkdirSync(join(root, "product"));
  writeFileSync(join(root, "product/PLAN.md"), Array.from({ length: 120 }, (_, i) => `line ${i}`).join("\n"));
  writeFileSync(join(root, "notes.md"), "a\nb\n");
  g("add", "-A");
  g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "start");
  return root;
}

test("the morning's accident: a script that empties the plan file is a miss, sent without the file's content", () => {
  const root = repo();
  try {
    writeFileSync(join(root, "product/PLAN.md"), "");
    const input = { hook_event_name: "PostToolUse", tool_name: "Bash", cwd: join(root, ".."), session_id: "s", tool_input: { command: `cd ${root} && python3 -c 'p="product/PLAN.md"; open(p,"w").write(fix(open(p).read()))'` } };
    const files = damage(after(input));
    assert.deepEqual(files, [{ path: "product/PLAN.md", signal: "emptied" }], "found from the session's parent folder, through the command's cd");
    const miss = toMiss(after(input), files, null, "git@git.example:fleet/app.git");
    assert.equal(miss.kind, "miss");
    assert.equal(miss.summary, "Bash emptied product/PLAN.md");
    assert.ok(!JSON.stringify(miss).includes("line 7"), "no content leaves the machine");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tracked file cut to a few lines is a miss; an ordinary edit and a non-repository folder are not", () => {
  const root = repo();
  try {
    writeFileSync(join(root, "product/PLAN.md"), "line 0\n");
    const cut = damage(after({ tool_name: "Edit", cwd: root, tool_input: { file_path: join(root, "notes.md") } }));
    assert.deepEqual(cut, [{ path: "product/PLAN.md", signal: "lost_lines", lost: 119, had: 120 }]);
    writeFileSync(join(root, "product/PLAN.md"), readFileSync(join(root, "product/PLAN.md"), "utf8") + Array.from({ length: 118 }, (_, i) => `new ${i}`).join("\n"));
    assert.deepEqual(damage(after({ tool_name: "Edit", cwd: root, tool_input: { file_path: join(root, "product/PLAN.md") } })), [], "rewritten, not lost");
    assert.deepEqual(damage(after({ tool_name: "Read", cwd: root, tool_input: { file_path: join(root, "notes.md") } })), [], "only calls that can write");
    assert.deepEqual(damage(after({ tool_name: "Bash", cwd: tmpdir(), tool_input: { command: "ls" } }), { run: () => null }), []);
    assert.equal(toMiss(after({ tool_name: "Bash" }), []), null);
    assert.equal(toMiss(after({ tool_name: "Bash" }), cut).summary, "Bash product/PLAN.md lost 119 of 120 lines", "named as lost lines, not as the cut command");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a deletion already staged is deliberate, not a miss (ODIN-432)", () => {
  const root = repo();
  try {
    execFileSync("git", ["-C", root, "rm", "-q", "product/PLAN.md"], { stdio: "ignore" });
    assert.deepEqual(damage(after({ tool_name: "Bash", cwd: root, tool_input: { command: "ls" } })), [], "git rm: a refactor, not damage");
    execFileSync("git", ["-C", root, "reset", "-q", "HEAD", "product/PLAN.md"], { stdio: "ignore" });
    assert.deepEqual(damage(after({ tool_name: "Bash", cwd: root, tool_input: { command: "ls" } })), [], "unstaged too since ODIN-455: git restores it");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tracked file deleted with rm is not a miss; one still there that lost its lines is, counted as git counts (ODIN-455)", () => {
  const root = repo();
  try {
    // QC's clean-up of 2026-11-30: old copies removed with rm, nothing staged.
    rmSync(join(root, "product/PLAN.md"));
    assert.deepEqual(damage(after({ tool_name: "Bash", cwd: root, tool_input: { command: "rm product/PLAN.md" } })), []);
    // A real cut of a file that ends in a newline: 126 lines, 1 left, reads "lost 125 of 126", not "of 127".
    writeFileSync(join(root, "notes.md"), Array.from({ length: 126 }, (_, i) => `n ${i}\n`).join(""));
    execFileSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "notes"], { stdio: "ignore" });
    writeFileSync(join(root, "notes.md"), "n 0\n");
    const cut = damage(after({ tool_name: "Bash", cwd: root, tool_input: { command: "ls" } }));
    assert.deepEqual(cut, [{ path: "notes.md", signal: "lost_lines", lost: 125, had: 126 }]);
    assert.equal(toMiss(after({ tool_name: "Bash" }), cut).summary, "Bash notes.md lost 125 of 126 lines");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
