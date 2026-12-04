// TYPES-2 (src/lib): the real bugs the type check found there, each pinned by a test.
// Most of them were queries against columns, tables or functions that the database does not
// have; those tests read src/types/supabase.generated.ts (generated from the repo schema by
// `npm run db:types`) so the same mistake fails here even while next.config ignores tsc errors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compositeProductCode } from "../src/lib/products/modularRoles.ts";
import { toJson } from "../src/lib/supabase/json.ts";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const generated = read("src/types/supabase.generated.ts");

/** Column names of a table's Row type in the generated file. */
function rowColumns(table) {
  const start = generated.indexOf(`\n      ${table}: {\n        Row: {\n`);
  assert.notEqual(start, -1, `table ${table} is in the generated types`);
  const body = generated.slice(start).split("\n        Row: {\n")[1].split("\n        }")[0];
  return new Set([...body.matchAll(/^ {10}([a-z_0-9]+)\??:/gm)].map((m) => m[1]));
}

/** Names of the database functions in the generated types. */
function functionNames() {
  const block = generated.split("\n    Functions: {\n")[1].split("\n    Enums: {")[0];
  return new Set([...block.matchAll(/^ {6}([a-z_0-9]+):/gm)].map((m) => m[1]));
}

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

test("the payroll sheet of the expenses export only selects salary_payments columns that exist", () => {
  // It selected net_amount, base_salary, commission_total, deductions and status, which
  // salary_payments does not have, so PostgREST refused the query and the export always failed.
  const source = read("src/lib/actions/backup.ts");
  const select = source.match(/from\("salary_payments"\)\s*\.select\("([^"]+)"\)/);
  assert.ok(select, "the export reads salary_payments");
  const columns = rowColumns("salary_payments");
  for (const column of select[1].split(",").map((c) => c.trim())) {
    assert.ok(columns.has(column), `salary_payments.${column} exists`);
  }
});

test("the language switch does not read or write profiles.locale, which does not exist", () => {
  // The update failed for every logged-in user and returned before the locale cookie was set.
  assert.equal(rowColumns("profiles").has("locale"), false);
  const source = read("src/lib/actions/locale.ts");
  assert.doesNotMatch(source, /from\("profiles"\)/);
  assert.match(source, /cookieStore\.set\(LOCALE_COOKIE, locale/);
});

test("every database function called by name from src/lib exists", () => {
  // createExpenseAction fell back to create_expense_atomic and src/lib/actions/payroll.ts called
  // process_payroll_atomic; neither function exists.
  const known = functionNames();
  const missing = [];
  for (const file of sourceFiles(fileURLToPath(new URL("src/lib", root)))) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\.rpc\(\s*"([a-z_0-9]+)"/g)) {
      if (!known.has(m[1])) missing.push(`${m[1]} (${file})`);
    }
  }
  assert.deepEqual(missing, []);
});

test("warehouse stock no longer falls back to products.warehouse_id, which does not exist", () => {
  assert.equal(rowColumns("products").has("warehouse_id"), false);
  const source = read("src/lib/inventory/warehouseProductStock.ts");
  assert.doesNotMatch(source, /select\("[^"]*warehouse_id[^"]*"\)\s*\.eq\("id", productId\)/);
  assert.doesNotMatch(source, /product\.warehouse_id/);
});

test("deleting a product only purges tables that exist and have product_id", () => {
  // inventory_audit_items (dropped) and warehouse_slip_items (never created) were listed.
  const source = read("src/lib/products/deleteProductService.ts");
  const list = source.match(/const PURGE_TABLES = \[([\s\S]*?)\] as const;/);
  assert.ok(list, "the purge list is a typed constant");
  const tables = [...list[1].matchAll(/"([a-z_0-9]+)"/g)].map((m) => m[1]);
  assert.ok(tables.length > 0);
  for (const table of tables) {
    assert.ok(rowColumns(table).has("product_id"), `${table}.product_id exists`);
  }
});

test("a seat + base kit gets a code, or a clear refusal instead of a NOT NULL error", () => {
  assert.equal(compositeProductCode("S1", "B2"), "S1-B2");
  assert.equal(compositeProductCode(" S1 ", ""), "S1");
  assert.equal(compositeProductCode("", "B2"), "B2");
  assert.equal(compositeProductCode("  ", ""), "", "no code: the action refuses before the insert");
  const source = read("src/lib/actions/productBom.ts");
  // I18N-3: the refusal is products.bomErrors.componentsNoCode ("Komponent məhsulların kodu yoxdur" in az).
  assert.match(source, /if \(!code\) return \{ success: false, error: \(await serverT\(\)\)\("products\.bomErrors\.componentsNoCode"\) \}/);
});

test("toJson sends what JSON.stringify would send", () => {
  assert.deepEqual(toJson({ a: 1, b: undefined, c: null, d: [1, "x"] }), { a: 1, c: null, d: [1, "x"] });
  assert.equal(toJson(undefined), null);
  assert.equal(toJson(new Date("2026-12-03T00:00:00Z")), "2026-12-03T00:00:00.000Z");
});
