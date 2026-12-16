import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_BYTES, toDeltas } from "./build.mjs";

const item = (n, links = []) => ({ id: `code:r/${n}`, kind: "code", title: `${n}`, hash: `h${n}`, links, findings: [] });
const ids = (ds) => ds.flatMap((d) => d.items.map((i) => i.id));
const size = (d) => Buffer.byteLength(JSON.stringify(d));

test("a scan of 2,715 items goes in requests under the gateway's 1 MiB, every item once, parts once", () => {
  const links = Array.from({ length: 12 }, (_, k) => ({ to: `code:r/src/some/long/folder/name/\u0111\u01b0\u1eddng-${k}.ts`, kind: "imports" }));
  const scan = { parts: [{ id: "r", label: "r" }], items: Array.from({ length: 2715 }, (_, n) => item(n, links)) };
  assert.ok(size(scan) > 1024 * 1024, "the scan is over the limit in one request");
  const ds = toDeltas(scan);
  assert.ok(ds.length > 1 && ds.every((d) => size(d) <= MAX_BYTES && size(d) < 1024 * 1024), `${ds.map(size)}`);
  assert.deepEqual(ids(ds), scan.items.map((i) => i.id));
  assert.deepEqual(ds.flatMap((d) => d.parts), scan.parts);
});

test("items and removed ids together respect the count; what is gone is reported once", () => {
  const scan = { parts: [], items: [0, 1, 2, 3].map((n) => item(n)) };
  const ds = toDeltas(scan, { "code:r/0": "h0", "code:r/x": "hx", "code:r/y": "hy" }, { size: 3, request: "q1" });
  assert.ok(ds.every((d) => d.items.length + d.deleted.length <= 3 && d.request === "q1" && d.source === "code"));
  assert.deepEqual(ds.flatMap((d) => d.deleted), ["code:r/x", "code:r/y"]);
  assert.deepEqual(ids(ds), ["code:r/0", "code:r/1", "code:r/2", "code:r/3"]);
});

test("a moved file's old id travels with its new item, whichever request that is", () => {
  const scan = { parts: [], items: [0, 1, 2, 3].map((n) => item(n)) };
  const ds = toDeltas(scan, { "code:r/old": "h3" }, { size: 2 });
  const d = ds.find((x) => x.deleted.includes("code:r/old"));
  assert.ok(d.items.some((i) => i.id === "code:r/3"));
  assert.equal(ds.flatMap((x) => x.deleted).length, 1);
});

test("an item over the limit goes alone, and an empty scan is still one request", () => {
  const ds = toDeltas({ parts: [], items: [item(0), item(1, [{ to: "x".repeat(500), kind: "imports" }]), item(2)] }, {}, { bytes: 300 });
  assert.deepEqual(ds.map((d) => d.items.length), [1, 1, 1]);
  assert.equal(toDeltas({ parts: [], items: [] }).length, 1);
});
