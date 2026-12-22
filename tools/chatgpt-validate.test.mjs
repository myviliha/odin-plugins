import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkEntries, checkPlugin } from "./chatgpt-validate.mjs";
import { portable, portableMcp, withApp, appFile, appId } from "./chatgpt-package.mjs";
import { readFileSync } from "node:fs";
import { root } from "./packages.mjs";

function stage(edit = (m, mcp) => {}) {
  const dir = mkdtempSync(join(tmpdir(), "odin-validate-test-"));
  const codex = JSON.parse(readFileSync(join(root, "openai/.codex-plugin/plugin.json"), "utf8"));
  const mcp = portableMcp(JSON.parse(readFileSync(join(root, "openai/.mcp.json"), "utf8")));
  const m = portable(codex);
  edit(m, mcp);
  writeFileSync(join(dir, "plugin.json"), JSON.stringify(m));
  writeFileSync(join(dir, "mcp.json"), JSON.stringify(mcp));
  cpSync(join(root, "openai/skills"), join(dir, "skills"), { recursive: true });
  cpSync(join(root, "openai/assets"), join(dir, "assets"), { recursive: true });
  return dir;
}

test("the package the repo builds breaks no documented rule", () => {
  assert.deepEqual(checkPlugin(stage()), []);
});

test("each broken rule is named by OpenAI's own code", () => {
  const codes = (edit) => checkPlugin(stage(edit)).map((e) => e.split(":")[0]);
  assert.ok(codes((m) => (m.version = "1.0")).includes("plugin_version_not_semver"));
  assert.ok(codes((m) => delete m.author).includes("plugin_author_name_missing"));
  assert.ok(codes((m) => (m.extensions["com.openai"].interface.category = "Misc")).includes("plugin_category_unknown"));
  assert.ok(codes((m) => (m.extensions["com.openai"].interface.logo = "assets/odin-icon.png")).includes("branding_asset_path_missing_root_prefix"));
  assert.ok(codes((m, mcp) => delete mcp.mcpServers.odin.extensions["com.openai"].auth.tokenUrl).includes("mcp_auth_incomplete"));
});

test("the workspace copy links the registered app by its id without the plugin_ prefix", () => {
  const ID = "plugin_asdk_app_6b224edde058819190adb1cf6efee32f";
  assert.equal(appId(ID), "asdk_app_6b224edde058819190adb1cf6efee32f");
  assert.equal(appId("asdk_app_x1"), "asdk_app_x1");
  const linked = (file) => {
    const dir = stage((m) => Object.assign(m, withApp(m)));
    if (file) writeFileSync(join(dir, ".app.json"), JSON.stringify(file));
    return checkPlugin(dir).map((e) => e.split(":")[0]);
  };
  assert.deepEqual(linked(appFile(ID)), []);
  assert.ok(linked({ apps: { odin: { id: ID } } }).includes("app_id_has_plugin_prefix"));
  assert.ok(linked(null).includes("app_manifest_missing"));
  assert.ok(linked({ apps: {} }).includes("app_manifest_apps_missing"));
  // the marketplace package carries no link
  assert.equal(portable(JSON.parse(readFileSync(join(root, "openai/.codex-plugin/plugin.json"), "utf8"))).extensions["com.openai"].apps, undefined);
});

test("archive entries are checked for root, duplicates and unsafe paths", () => {
  assert.deepEqual(checkEntries(["plugin.json", "mcp.json", "skills/odin/SKILL.md"]), []);
  assert.ok(checkEntries(["odin/plugin.json"]).some((e) => e.startsWith("plugin_root_in_directory")));
  assert.ok(checkEntries(["plugin.json", "../x"]).some((e) => e.startsWith("archive_member_path_has_parent_segment")));
  assert.ok(checkEntries(["plugin.json", "A.md", "a.md"]).some((e) => e.startsWith("archive_member_path_duplicate")));
  assert.ok(checkEntries([]).includes("archive_empty"));
});
