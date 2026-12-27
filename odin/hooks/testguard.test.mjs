import test from "node:test";
import assert from "node:assert/strict";
import { changed } from "./gate.mjs";
import { signsOf, testSigns } from "./testguard.mjs";

test("signs of a weakened test", () => {
  assert.deepEqual(signsOf("it('a', () => {", "it.skip('a', () => {"), ["skipped-test"]);
  assert.deepEqual(signsOf("it('a', () => {", "it.only('a', () => {"), ["focused-test"]);
  assert.deepEqual(signsOf("#[test]\nfn a() {}\n#[test]\nfn b() {}", "#[test]\nfn a() {}"), ["removed-test"]);
  assert.deepEqual(signsOf("#[tokio::test]\nasync fn a() {}", "#[tokio::test]\n#[ignore]\nasync fn a() {}"), ["skipped-test"]);
  assert.deepEqual(signsOf("def test_a():", "@pytest.mark.skip\ndef test_a():"), ["skipped-test"]);
  assert.deepEqual(signsOf("expect(total).toBe(5);", "expect(total).toBe(6);"), ["expected-changed"]);
  assert.deepEqual(signsOf("assert_eq!(total(1), 5);", "assert_eq!(total(1), 6);"), ["expected-changed"]);
  assert.deepEqual(signsOf("assert total == 5", "assert total == 6"), ["expected-changed"]);
});

test("a stricter or a new test says nothing", () => {
  assert.deepEqual(signsOf("it('a', () => {", "it('a', () => {\nit('b', () => {"), []);
  assert.deepEqual(signsOf("it.skip('a', () => {", "it('a', () => {"), []);
  assert.deepEqual(signsOf("expect(total).toBe(5);", "expect(total).toBe(5);\nexpect(tax).toBe(1);"), []);
  assert.deepEqual(signsOf("submit(form)", "submit(only)"), []);
  assert.equal(testSigns("Write", { file_path: "/x/a.test.ts", content: "it.skip('a')" }, () => null), null);
  assert.equal(testSigns("Edit", { file_path: "/x/a.ts", old_string: "it('a')", new_string: "" }), null);
});

test("only the names are sent, and such an edit is judged each time", () => {
  const input = { tool_name: "Edit", tool_input: { file_path: "/x/a.test.ts", old_string: "it('secret plan')", new_string: "" } };
  const sent = changed(input, undefined, () => true);
  assert.equal(sent.test_signs, "removed-test");
  assert.ok(!JSON.stringify(sent).includes("secret plan"));
  const rust = { file_path: "/x/a.rs", content: "fn a() {}\n#[cfg(test)]\nmod t {\n#[test]\n#[ignore]\nfn a() {}" };
  assert.equal(testSigns("Write", rust, () => "fn a() {}\n#[cfg(test)]\nmod t {\n#[test]\nfn a() {}"), "skipped-test");
});
