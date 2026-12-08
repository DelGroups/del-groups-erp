// KIT-1: a kit (products.is_composite + product_bom) never keeps stock. Its sales write stock_movements on the
// BOM components (qty × BOM qty), the same as warehouse_stocks and FIFO already did; an opening balance on top
// of existing stock is refused; stock_integrity_report() flags warehouse stock that differs from FIFO.
// The database side is checked by supabase/tests/kit_component_movements.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  describeOpeningBalanceConflicts,
  isMissingConflictCheck,
} from "../src/modules/inventory/lib/openingBalanceConflicts.ts";
import { AUTO_FIX_KINDS, INFO_KINDS, STOCK_ISSUE_KINDS } from "../src/modules/inventory/lib/stockIntegrity.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const MIGRATION = "supabase/migrations/20261225100000_kit_component_movements.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("the conflict message names each product once with its stock, at most five", () => {
  const rows = [
    { line_no: 1, product_id: "a", product_name: "Aren 2.3 Ag", warehouse_id: "w", current_stock: 403 },
    { line_no: 2, product_id: "b", product_name: "Eiffel Standard", warehouse_id: "w", current_stock: 372.0004 },
    { line_no: 3, product_id: "a", product_name: "Aren 2.3 Ag", warehouse_id: "w", current_stock: 403 },
  ];
  assert.equal(describeOpeningBalanceConflicts(rows), "Aren 2.3 Ag (403), Eiffel Standard (372)");
  const many = Array.from({ length: 7 }, (_, i) => ({ line_no: i, product_id: `p${i}`, product_name: `P${i}`, warehouse_id: "w", current_stock: i + 1 }));
  assert.equal(describeOpeningBalanceConflicts(many), "P0 (1), P1 (2), P2 (3), P3 (4), P4 (5) +2");
});

test("a missing check function (migration not applied yet) does not block posting", () => {
  assert.equal(isMissingConflictCheck({ code: "PGRST202", message: "x" }), true);
  assert.equal(isMissingConflictCheck({ message: "Could not find the function public.inventory_initial_balance_conflicts" }), true);
  assert.equal(isMissingConflictCheck({ code: "42501", message: "permission denied" }), false);
  assert.equal(isMissingConflictCheck(null), false);
});

test("the post action checks opening balances before any stock moves", () => {
  const src = read("src/modules/inventory/actions/initialBalance.ts");
  const post = src.slice(src.indexOf("export async function postInitialBalanceDocumentAction"));
  const check = post.indexOf('admin.rpc("inventory_initial_balance_conflicts"');
  assert.ok(check > 0, "the action calls the conflict check");
  assert.ok(check < post.indexOf("for (const item of items)"), "the check runs before the line loop");
  assert.match(post, /if \(entryType === "opening_balance"\)/);
  assert.match(post, /initialBalance\.errors\.stockExists/);
});

test("migration: kit sale and reversal movements go to the components; conflict check is server-only", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.handle_sales_posted_inventory\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\._reverse_sales_invoice_posting\(/);
  assert.equal((sql.match(/LEFT JOIN public\.product_bom k ON COALESCE\(p\.is_composite, false\)/g) || []).length, 2);
  assert.match(sql, /si\.quantity \* COALESCE\(k\.quantity, 1\)/);
  assert.match(sql, /'sale_void'/);
  assert.match(sql, /'fifo_mismatch'/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.inventory_initial_balance_conflicts\(p_document_id uuid\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.inventory_initial_balance_conflicts\(uuid\) FROM PUBLIC, anon, authenticated/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/kit_component_movements\.sql/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261225100000_kit_component_movements/);
});

test("fifo_mismatch is listed on the stock integrity page and needs a person", () => {
  assert.ok(STOCK_ISSUE_KINDS.includes("fifo_mismatch"));
  assert.ok(!AUTO_FIX_KINDS.includes("fifo_mismatch"));
  assert.ok(!INFO_KINDS.includes("fifo_mismatch"));
});

test("texts exist in az, en and ru", () => {
  const keys = ["initialBalance.errors.stockExists"];
  for (const messages of [azMessages, enMessages, ruMessages]) {
    for (const key of keys) assert.notEqual(translate(messages, key), key, key);
    assert.match(translate(messages, "initialBalance.errors.stockExists", { items: "Aren (403)" }), /Aren \(403\)/);
  }
});
