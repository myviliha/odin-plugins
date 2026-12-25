import assert from "node:assert/strict";
import { test } from "node:test";
import { pipelineOf } from "./pipeline.mjs";

const repo = (files) => ({ list: () => Object.keys(files), read: (_, p) => (files[p] ? { text: files[p] } : null) });

test("GitLab jobs say their kind, environment, paths and whether they can stop, and no command leaves", () => {
  const r = pipelineOf("r", repo({ ".gitlab-ci.yml": 'stages: [test, deploy]\n.base:\n  stage: test\nunit:\n  extends: .base\n  script:\n    - cargo test --token SECRETVALUE\n  rules:\n    - changes: ["crates/**/*"]\nship:\n  stage: deploy\n  environment:\n    name: production\n  when: manual\n  script: |\n    helm upgrade x\nundo:\n  stage: deploy\n  when: manual\n  script: helm rollback x\n' }));
  assert.deepEqual(r.jobs.map((j) => [j.name, j.kinds, j.environment, j.manual, j.may_fail, j.paths]), [
    ["unit", ["test"], undefined, false, false, ["crates/**/*"]],
    ["ship", ["deploy"], "production", true, false, []],
    ["undo", ["deploy", "rollback"], undefined, true, false, []],
  ]);
  assert.ok(!JSON.stringify(r).includes("SECRETVALUE"));
});

test("GitHub Actions jobs are read with the workflow's paths", () => {
  const r = pipelineOf("r", repo({ ".github/workflows/ci.yml": "name: CI\non:\n  push:\n    paths:\n      - 'src/**'\njobs:\n  test:\n    runs-on: ubuntu-latest\n    continue-on-error: true\n    steps:\n      - run: npm test\n" }));
  assert.deepEqual(r.jobs, [{ file: ".github/workflows/ci.yml", name: "test", stage: "CI", kinds: ["test"], environment: undefined, manual: false, may_fail: true, paths: ["src/**"] }]);
});
