// STK-1: stock transfers between warehouses. The path switch (LOT_TRACKING / STOCK_TRANSFERS_V2 / old path),
// the RPC payload (database numbering, idempotency key), the warehouse scope, list filters and totals, the
// gates of the actions and routes, the migration's promises and the texts in az / en / ru. The database
// behaviour is checked by supabase/tests/stock_transfers_atomic.sql (and lot_outbound.sql for lots).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transferNumberFromRpc, transferPath, transferRpcPayload } from "../src/modules/inventory/lib/stockTransferRpc.ts";
import { EMPTY_TRANSFER_FILTER, filterStockTransfers, stockTransferHref, stockTransferTotals } from "../src/modules/inventory/lib/stockTransferList.ts";
import { isStockTransfersV2Enabled, warehousesInScope } from "../src/lib/features/stockTransfersV2.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

test("the flag is off unless STOCK_TRANSFERS_V2 is true", () => {
  assert.equal(isStockTransfersV2Enabled({}), false);
  assert.equal(isStockTransfersV2Enabled({ STOCK_TRANSFERS_V2: "TRUE" }), true);
});

test("the one-transaction path is used with lots or with STOCK_TRANSFERS_V2; otherwise the old path", () => {
  assert.equal(transferPath(false, false), "legacy");
  assert.equal(transferPath(false), "legacy", "the old call shape still works");
  assert.equal(transferPath(true, false), "rpc");
  assert.equal(transferPath(false, true), "rpc");
  assert.equal(transferPath(true, true), "rpc");
});

test("the RPC payload: null number = the database numbers it; the idempotency key travels", () => {
  const payload = { from_warehouse_id: A, to_warehouse_id: B, transfer_date: "2026-11-27", items: [] };
  const line = { id: "x", product_id: A, product_code: "P", product_name: "P", unit: "Ədəd", quantity: 2, available_stock: 5 };
  const v2 = transferRpcPayload(payload, [line], null, "key-1");
  assert.equal(v2.reference_number, null);
  assert.equal(v2.idempotency_key, "key-1");
  const old = transferRpcPayload(payload, [line], "TRN-2026-1234");
  assert.equal(old.reference_number, "TRN-2026-1234");
  assert.equal(old.idempotency_key, null);
  assert.equal(transferNumberFromRpc({ reference_number: "TRN-2026-000007" }), "TRN-2026-000007");
  assert.equal(transferNumberFromRpc(null), null);
});

test("both warehouses must be in the user's scope (empty scope = all; admins always)", () => {
  assert.equal(warehousesInScope({ isAdmin: false, allowed: [], from: A, to: B }), true);
  assert.equal(warehousesInScope({ isAdmin: false, allowed: [A], from: A, to: B }), false);
  assert.equal(warehousesInScope({ isAdmin: false, allowed: [A, B], from: A, to: B }), true);
  assert.equal(warehousesInScope({ isAdmin: true, allowed: [A], from: A, to: B }), true);
});

test("the list filters by number, product or note, warehouses, status, who and dates; totals count completed only", () => {
  const rows = [
    { referenceNumber: "TRN-2026-000001", transferDate: "2026-11-01", fromWarehouseId: A, toWarehouseId: B, status: "completed", notes: "for the shop", productText: "P-1 Plywood", createdBy: "u1", totalQuantity: 3 },
    { referenceNumber: "TRN-2026-000002", transferDate: "2026-11-10", fromWarehouseId: B, toWarehouseId: A, status: "cancelled", notes: null, productText: "Q-1 Glue", createdBy: "u2", totalQuantity: 5 },
    { referenceNumber: "TRN-2026-000003", transferDate: "2026-11-20", fromWarehouseId: A, toWarehouseId: B, status: "completed", notes: "", productText: "P-1 Plywood", createdBy: "u1", totalQuantity: 1.5 },
  ];
  const f = (over) => filterStockTransfers(rows, { ...EMPTY_TRANSFER_FILTER, ...over }).map((r) => r.referenceNumber);
  assert.equal(f({}).length, 3);
  assert.deepEqual(f({ search: "glue" }), ["TRN-2026-000002"]);
  assert.deepEqual(f({ search: "shop" }), ["TRN-2026-000001"]);
  assert.deepEqual(f({ search: "000003" }), ["TRN-2026-000003"]);
  assert.equal(f({ fromWarehouseId: A }).length, 2);
  assert.equal(f({ toWarehouseId: A }).length, 1);
  assert.equal(f({ status: "cancelled" }).length, 1);
  assert.equal(f({ createdBy: "u1" }).length, 2);
  assert.equal(f({ from: "2026-11-05", to: "2026-11-15" }).length, 1);
  assert.deepEqual(stockTransferTotals(rows), { count: 2, quantity: 4.5 });
  assert.equal(stockTransferHref(A), `/inventory/transfers/${A}`);
});

test("the route: warehouse scope and database numbering only with the flag; the old path otherwise", () => {
  const route = read("src/app/api/inventory/transfers/route.ts");
  assert.match(route, /requirePermissionApi\("can_manage_warehouses"\)/);
  assert.match(route, /if \(v2\) \{[\s\S]*warehousesInScope/);
  assert.match(route, /transferPath\(isLotTrackingEnabled\(\), v2\)/);
  assert.match(route, /databaseNumber: v2/);
  const server = read("src/modules/inventory/lib/stockTransferServer.ts");
  assert.match(server, /options\.databaseNumber \? null : referenceNumber/);
  assert.match(server, /isMissingRpc\(error\)/, "before the SQL runs, the old path still writes the transfer");
});

test("actions and pages: flag first, then the permission; cancel checks the scope and calls the database once", () => {
  const src = read("src/modules/inventory/actions/stockTransferDocs.ts");
  assert.match(src, /isStockTransfersV2Enabled\(\)/);
  assert.match(src, /guard\("can_manage_warehouses"\)[\s\S]*warehousesInScope[\s\S]*cancel_stock_transfer/);
  assert.ok(!/\.from\("stock_(transfers|movements)"\)\.(insert|update|delete)/.test(src), "never writes the tables directly");
  for (const p of ["src/app/inventory/transfers/page.tsx", "src/app/inventory/transfers/[id]/page.tsx"]) {
    assert.match(read(p), /if \(!isStockTransfersV2Enabled\(\)\) notFound\(\)/);
  }
  assert.match(read("src/lib/shell/shell.ts"), /path: "\/inventory\/transfers"[^}]*flag: "stockTransfersV2"/);
});

test("the migration: replaces post_stock_transfer keeping the lots, sequence numbers, cancel, server-only grants, nothing deleted", () => {
  const sql = read("supabase/migrations/20261201110000_stock_transfers_atomic.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.post_stock_transfer\(p_payload JSONB\)/);
  assert.match(sql, /lot_ctx_begin/, "lots keep moving with the goods");
  assert.match(sql, /nextval\('public\.stock_transfer_no_seq'\)/);
  assert.match(sql, /idempotency_key/);
  assert.match(sql, /use_document_date\(v_date\)/);
  assert.match(sql, /product_bom/);
  assert.match(sql, /is_service/);
  assert.match(sql, /'TRANSFER_CANCEL_OUT'/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.cancel_stock_transfer\(UUID, TEXT, UUID\) TO service_role/);
  assert.ok(!/DELETE FROM public\.stock_/i.test(sql), "nothing is deleted");
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261201110000_stock_transfers_atomic/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/stock_transfers_atomic\.sql/);
});

test("texts in az, en and ru", () => {
  for (const m of [azMessages, enMessages, ruMessages]) {
    assert.ok(m.nav.items.stockTransferList);
    for (const key of ["title", "new", "from", "to", "colNo", "status_completed", "status_cancelled", "cancel", "cancelReason", "move_TRANSFER_OUT", "move_TRANSFER_CANCEL_IN"]) {
      assert.ok(m.stockTransfers[key], key);
    }
    for (const key of ["notFound", "reasonRequired", "scope"]) assert.ok(m.stockTransfers.errors[key], key);
  }
  assert.ok(!/[А-Яа-я]/.test(JSON.stringify(azMessages.stockTransfers)), "no Cyrillic in az");
});

test("STK-3: plain lines (no chosen lots) are kept: the fix migration tests the lots NULL-safely", () => {
  const fix = read("supabase/migrations/20261201130000_stock_transfer_plain_lines.sql");
  assert.match(fix, /CREATE OR REPLACE FUNCTION public\.post_stock_transfer\(p_payload JSONB\)/);
  assert.match(fix, /AND NOT COALESCE\(jsonb_typeof\(value -> 'lots'\) = 'array' AND jsonb_array_length\(value -> 'lots'\) > 0, false\)/);
  assert.match(fix, /OR COALESCE\(jsonb_typeof\(value -> 'lots'\) = 'array' AND jsonb_array_length\(value -> 'lots'\) > 0, false\)/);
  // The executable part of the fix has no bare (NULL-unsafe) version of the test left.
  const code = fix.replace(/--.*$/gm, "");
  assert.ok(!/NOT \(jsonb_typeof\(value -> 'lots'\)/.test(code));
  assert.ok(!/OR \(jsonb_typeof\(value -> 'lots'\)/.test(code));
  assert.match(fix, /lot_ctx_begin/, "lots still move with the goods");
  assert.match(fix, /nextval\('public\.stock_transfer_no_seq'\)/, "STK-1 numbering kept");
  // The lot test covers a plain-only transfer and cancelling both kinds.
  const lotTest = read("supabase/tests/lot_outbound.sql");
  assert.match(lotTest, /FAIL plain-only transfer lost its line/);
  assert.match(lotTest, /cancel mixed transfer/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261201130000_stock_transfer_plain_lines/);
});
