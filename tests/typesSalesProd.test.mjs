// TYPES-2 (sales, purchases, production): the real bugs the type check found there, each
// pinned by a test. Queries are checked against src/types/supabase.generated.ts, which is
// generated from the repo schema (the production schema) by `npm run db:types`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toPolywoodSaleMode } from "../src/modules/sales/lib/fetchSales.ts";
import { actionErrorOf } from "../src/modules/production/lib/actionError.ts";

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

function assertColumnsExist(table, list, label) {
  const columns = rowColumns(table);
  for (const column of list.split(",").map((c) => c.trim()).filter(Boolean)) {
    assert.ok(columns.has(column), `${label}: ${table}.${column} exists`);
  }
}

const production = read("src/modules/production/actions/production.ts");

test("production contractors are read and written with columns that exist", () => {
  // CONTRACTOR_FIELDS asked for contractor_id and notes, which production_contractors does not
  // have: every order loaded without its contractor, and saving one failed (after the old row
  // had already been deleted).
  const fields = production.match(/const CONTRACTOR_FIELDS =\s*"([^"]+)"/);
  assert.ok(fields);
  assertColumnsExist("production_contractors", fields[1], "CONTRACTOR_FIELDS");

  const inserts = [...production.matchAll(/from\("production_contractors"\)\.insert\(\[\s*\{([\s\S]*?)\}/g)];
  assert.ok(inserts.length >= 2, "both contractor inserts are checked");
  const columns = rowColumns("production_contractors");
  for (const [, body] of inserts) {
    for (const [, key] of body.matchAll(/^\s*([a-z_]+):/gm)) {
      assert.ok(columns.has(key), `production_contractors insert: ${key} exists`);
    }
  }
});

test("creating a production order with materials only selects products columns that exist", () => {
  // It selected products.warehouse_id, so the query failed and the new order was deleted again.
  const select = production.match(/const \{ data: products, error: productsError \} = await admin\s*\.from\("products"\)\s*\.select\("([^"]+)"\)/);
  assert.ok(select, "the materials product lookup is found");
  assertColumnsExist("products", select[1], "order materials lookup");
});

test("production contractor options only select suppliers columns that exist", () => {
  const source = read("src/modules/production/lib/expenseSupport.ts");
  for (const [, list] of source.matchAll(/from\("suppliers"\)\s*\.select\("([^"]+)"\)/g)) {
    assertColumnsExist("suppliers", list, "party options");
  }
});

test("the production order page defines the toast variant it renders", () => {
  // <ToastMessage variant={toastVariant} /> used a name that was never declared: a ReferenceError
  // on every render of /production/[id].
  const source = read("src/modules/production/components/ProductionOrderDetailPage.tsx");
  assert.match(source, /variant={toastVariant}/);
  assert.match(source, /const \{[^}]*variant: toastVariant[^}]*\} = useToast\(\)/);
});

test("a failed logistics update returns its error message", () => {
  // mutateOmittingMissingColumns returns the message as a string; error.message was undefined.
  const start = production.indexOf("export async function updateProductionLogisticsAction");
  const body = production.slice(start, production.indexOf("\nexport ", start + 10));
  assert.doesNotMatch(body, /error: error\.message/);
  assert.match(body, /if \(error\) return \{ success: false, error \};/);
});

test("actionErrorOf reads the error of a failed result only", () => {
  assert.equal(actionErrorOf({ success: false, error: "boom" }), "boom");
  assert.equal(actionErrorOf({ success: true }), undefined);
});

test("sale lines read their Polywood mode as one of the two stored modes", () => {
  assert.equal(toPolywoodSaleMode("full_sheet"), "full_sheet");
  assert.equal(toPolywoodSaleMode("linear_m"), "linear_m");
  assert.equal(toPolywoodSaleMode("meter"), "linear_m", "the older name of linear metres");
  assert.equal(toPolywoodSaleMode(""), null);
  assert.equal(toPolywoodSaleMode(null), null);
  assert.equal(toPolywoodSaleMode(42), null);
});
