// SEC-2: SECURITY DEFINER writer functions check the caller or are closed to logged-in users
// (supabase/migrations/20261208100000_function_permission_checks.sql), and the unused ones are
// dropped in a separate file for Del's approval (20261208110000_drop_unused_functions.sql).
// The database side is tested by supabase/tests/function_auth.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { allPermissionKeys } from "../src/types/database.types.ts";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const checks = read("supabase/migrations/20261208100000_function_permission_checks.sql");
const drops = read("supabase/migrations/20261208110000_drop_unused_functions.sql");

function srcFiles(dir) {
  const out = [];
  for (const entry of readdirSync(new URL(dir, root), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...srcFiles(path));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/supabase\.generated\.ts$|database\.types\.ts$/.test(entry.name)) out.push(path);
  }
  return out;
}
const appSources = srcFiles("src").map((path) => [path, read(path)]);

test("the database checks only permission keys the app knows", () => {
  const known = new Set(allPermissionKeys());
  const used = [...checks.matchAll(/_require_any_permission\(ARRAY\[([^\]]+)\]\)/g)].flatMap((m) =>
    [...m[1].matchAll(/'([a-z_]+)'/g)].map((k) => k[1])
  );
  assert.ok(used.length >= 5);
  for (const key of used) assert.ok(known.has(key), `${key} is a PermissionKey`);
});

test("production expenses post cash through the checked entry point", () => {
  const production = read("src/modules/production/actions/production.ts");
  assert.doesNotMatch(production, /rpc\("post_cash_transaction"/);
  assert.match(production, /rpc\("post_production_expense_cash"/);
  assert.match(checks, /FUNCTION public\.post_production_expense_cash\([\s\S]*?_require_any_permission\(ARRAY\['can_manage_production', 'can_manage_products'\]\)/);
});

test("no app code calls a function the drop migration removes", () => {
  const dropped = [...drops.matchAll(/^DROP FUNCTION IF EXISTS public\.([a-z_]+)\(/gm)].map((m) => m[1]);
  assert.equal(dropped.length, 13);
  for (const name of dropped.filter((n) => n !== "post_cash_transaction")) {
    for (const [path, source] of appSources) {
      assert.doesNotMatch(source, new RegExp(`rpc\\(\\s*["'\`]${name}["'\`]`), `${path} calls ${name}`);
    }
  }
  // Only the jsonb overload of post_cash_transaction goes; nothing in the app passes p_payload to it.
  assert.match(drops, /^DROP FUNCTION IF EXISTS public\.post_cash_transaction\(jsonb\);$/m);
  for (const [path, source] of appSources) {
    assert.doesNotMatch(source, /rpc\("post_cash_transaction",\s*\{\s*p_payload/, path);
  }
});

test("the drop migration only drops, and stays a separate file", () => {
  const statements = drops
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("--"));
  assert.ok(statements.every((line) => /^DROP FUNCTION IF EXISTS public\.[a-z_]+\([^)]*\);$/.test(line)), "only DROP FUNCTION IF EXISTS lines");
  assert.doesNotMatch(checks, /DROP FUNCTION/i);
});

test("functions the browser or a user-client server action calls are not closed", () => {
  // Closed (revoked) functions run only from SQL or with the service-role client.
  const closed = new Set([...checks.matchAll(/^ {4}'public\.([a-z_]+)\(/gm)].map((m) => m[1]));
  assert.ok(closed.size >= 50);
  for (const name of ["create_manual_expense_transaction", "rate_supplier_delivery", "process_mixed_dimensional_sale"]) {
    assert.ok(!closed.has(name), `${name} keeps EXECUTE for authenticated (checked inside)`);
  }
  const userClient = /createSupabaseServerClient\(|from "@\/lib\/supabase"/;
  for (const [path, source] of appSources) {
    if (!userClient.test(source) || /createSupabaseAdminClient\(/.test(source)) continue;
    for (const [, name] of source.matchAll(/\.rpc\(\s*["'`]([a-z_]+)["'`]/g)) {
      assert.ok(!closed.has(name), `${path} calls ${name} with the user's client, but SEC-2 closed it`);
    }
  }
});
