import assert from "node:assert/strict";
import { test } from "node:test";
import { manifestsOf, reduce, remoteKey, wanted } from "./parts.mjs";

test("ODIN-206: manifests are reduced to what the server reads, never source text", () => {
  assert.equal(reduce("apps/web/package.json", JSON.stringify({ name: "@a/web", scripts: { build: "SECRET=x next build" }, workspaces: ["apps/*"] })), JSON.stringify({ name: "@a/web", workspaces: ["apps/*"] }));
  const ci = reduce(".gitlab-ci.yml", "stages:\n  - test\n  - deploy\nvariables:\n  TOKEN: abc123\ndeploy:\n  script: ./ship.sh\n  environment: production\n");
  assert.equal(ci, "stages:\n  - test\n  - deploy\nenvironment: deploy");
  assert.ok(!ci.includes("abc123") && !ci.includes("ship.sh"));
  assert.equal(reduce("Cargo.toml", "[package]\nname = \"core\"\nversion = \"1\"\n[workspace]\nmembers = [\"crates/*\"]\n[dependencies]\nsecret = \"x\"\n"), "[package]\nname = \"core\"\n[workspace]\nmembers = [\"crates/*\"]");
  assert.equal(reduce("CONTRIBUTING.md", "Branch from develop, merge to main after a review. Password: hunter2"), "develop main review");
  assert.equal(reduce("turbo.json", JSON.stringify({ tasks: { build: { env: ["KEY"] } } })), JSON.stringify({ tasks: { build: {} } }));
});

test("ODIN-206: only manifest and workflow files are read; remotes key as the server does", () => {
  assert.ok(wanted("apps/web/package.json") && wanted(".github/workflows/ci.yml") && wanted("CODEOWNERS"));
  assert.ok(!wanted("src/index.ts") && !wanted(".env") && !wanted("docs/.github/workflows/x.yml"));
  assert.equal(remoteKey("git@git.avytrix.dev:viliha/Server.git"), "git.avytrix.dev/viliha/server");
  assert.equal(remoteKey("https://user@github.com/acme/app.git"), "github.com/acme/app");
  const got = manifestsOf("/r", { list: () => ["package.json", "src/a.ts"], read: () => ({ text: JSON.stringify({ name: "x" }) }) });
  assert.deepEqual(got, [{ path: "package.json", content: JSON.stringify({ name: "x" }) }]);
});
