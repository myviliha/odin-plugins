import test from "node:test";
import assert from "node:assert/strict";
import { added, statementsOf } from "./migrations.mjs";

const say = (sql) => statementsOf(sql).map((x) => [x.kind, x.table, ...x.marks].join(" ").trim());

test("a statement is told by its kind, its table and its marks", () => {
  assert.deepEqual(say("ALTER TABLE orders DROP COLUMN note;"), ["drop_column orders"]);
  assert.deepEqual(say("ALTER TABLE orders ADD COLUMN a int NOT NULL;"), ["add_column orders not_null"]);
  assert.deepEqual(say("ALTER TABLE orders ADD a int NOT NULL DEFAULT 0, ADD b text DEFAULT 'x;y'::text;"), ["add_column orders not_null default", "add_column orders default"]);
  assert.deepEqual(say("ALTER TABLE orders ADD COLUMN k uuid NOT NULL DEFAULT gen_random_uuid()"), ["add_column orders not_null volatile_default"]);
  assert.deepEqual(say("CREATE INDEX orders_a ON orders (a); CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS b ON public.orders (b)"), ["create_index orders", "create_index public.orders concurrently"]);
  assert.deepEqual(say("ALTER TABLE orders ALTER COLUMN a TYPE bigint, ALTER b SET NOT NULL"), ["alter_type orders", "set_not_null orders"]);
  assert.deepEqual(say("ALTER TABLE a ADD CONSTRAINT f FOREIGN KEY (x) REFERENCES b (id) NOT VALID; ALTER TABLE a VALIDATE CONSTRAINT f"), ["add_foreign_key a not_valid", "validate_constraint a"]);
  assert.deepEqual(say("INSERT INTO a SELECT 'it''s; DROP TABLE b'; ALTER TABLE a RENAME x TO y; ALTER TABLE a RENAME TO b; ALTER TYPE t ADD VALUE 'x'"), ["insert a", "rename_column a", "rename_table a", "add_enum_value"]);
});

test("comments and bodies are not statements, and a block is not known", () => {
  assert.deepEqual(say("-- DROP TABLE x;\n/* DROP TABLE y; /* z */ */ SET LOCAL lock_timeout = '5s'; DROP TABLE IF EXISTS p, \"Q\" CASCADE"), ["set_lock_timeout", "drop_table p", 'drop_table "Q"']);
  assert.deepEqual(say("CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN DELETE FROM a; END $$; DELETE FROM a; UPDATE a SET b = 1 WHERE c"), ["create_function", "delete a", "update a where"]);
  assert.deepEqual(say("DO $x$ BEGIN DROP TABLE a; END $x$; SELECT 1"), ["other", "other"]);
});

test("no value of a statement is in what is sent", () => {
  assert.ok(!JSON.stringify(statementsOf("INSERT INTO people (email) VALUES ('ana@example.com'); UPDATE people SET name = 'Ana' WHERE id = 7")).match(/ana|7/i));
});

test("only new SQL files of a migrations folder count, in order", () => {
  assert.deepEqual(added("db/migrations/0002_b.sql\nsrc/a.sql\ndb/migrations/0001_a.sql\ndb/migrations/0001_a.down.sql\nREADME.md"), ["db/migrations/0001_a.sql", "db/migrations/0002_b.sql"]);
});
