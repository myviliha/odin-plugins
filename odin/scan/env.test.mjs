import assert from "node:assert/strict";
import { finished } from "node:stream/promises";
import { test } from "node:test";
import { formatList, maskStream, maskText, parseArgs, refuseArgvValue } from "./env.mjs";

/** Write the chunks through a mask stream and answer the whole output. */
const through = async (secrets, chunks) => {
  const t = maskStream(secrets);
  const out = [];
  t.on("data", (d) => out.push(String(d)));
  for (const c of chunks) t.write(Buffer.from(c));
  t.end();
  await finished(t);
  return out.join("");
};

test("a secret split across two chunks is masked", async () => {
  const out = await through({ API_KEY: "sk_live_abcdef123456" }, ["starting with sk_live_abc", "def123456 now\n"]);
  assert.equal(out, "starting with [ODIN:API_KEY] now\n");
  assert.ok(!out.includes("sk_live"), "no part of the secret is left");
});

test("of two overlapping secrets the longer one is masked", async () => {
  const secrets = { SHORT: "password", LONG: "password-extended" };
  assert.equal(maskText("x password-extended y", secrets), "x [ODIN:LONG] y");
  assert.equal(maskText("x password y", secrets), "x [ODIN:SHORT] y");
  assert.equal(await through(secrets, ["a password-ext", "ended b"]), "a [ODIN:LONG] b");
});

test("values under 6 characters are not masked", async () => {
  const secrets = { PIN: "12345", TOKEN: "abcdef" };
  assert.equal(maskText("pin 12345 token abcdef", secrets), "pin 12345 token [ODIN:TOKEN]");
  assert.equal(await through({ PIN: "12345" }, ["pin 12", "345"]), "pin 12345");
});

test("a value given on the command line is refused", () => {
  assert.match(refuseArgvValue(["API_KEY", "sk_live_abcdef"]), /never given on the command line/);
  assert.equal(refuseArgvValue(["API_KEY"]), null);
  const o = parseArgs(["set", "API_KEY", "sk_live_abcdef", "--env", "development"]);
  assert.ok(refuseArgvValue(o.args));
});

test("the list never prints a value for a secret", () => {
  const out = formatList([
    {
      key: "API_KEY",
      type: "secret",
      values: [{ environment: "development", value: "sk_live_should_not_show", fingerprint: "0123456789abcdef" }],
      updated_at: "2026-12-22",
      updated_by: "Ana",
    },
    { key: "NEXT_PUBLIC_URL", type: "config", values: [{ environment: "development", value: "https://a.example" }, { environment: "staging", value: "https://b.example" }], updated_at: "2026-12-21", updated_by: null },
  ]);
  assert.ok(!out.includes("sk_live_should_not_show"));
  assert.ok(!out.includes("0123456789abcdef"));
  assert.match(out, /API_KEY\s+secret \(locked\)\s+development/);
  assert.match(out, /NEXT_PUBLIC_URL\s+config\s+development, staging/);
  assert.match(out, /by Ana/);
});

test("parseArgs keeps the child command after -- as given", () => {
  const o = parseArgs(["run", "--project", "pulse", "--repository", "gitlab-pulse-rainbow", "--env", "development", "--", "pnpm", "dev", "--port", "3000", "--", "x"]);
  assert.equal(o.command, "run");
  assert.equal(o.project, "pulse");
  assert.equal(o.repository, "gitlab-pulse-rainbow");
  assert.equal(o.env, "development");
  assert.deepEqual(o.child, ["pnpm", "dev", "--port", "3000", "--", "x"]);
  assert.throws(() => parseArgs(["ls", "--nope"]), /unknown argument/);
});
