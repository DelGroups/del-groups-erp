// KIT-2: a combined product (kit) on every stock path other than sales. The database side is checked by
// supabase/tests/kit_other_paths.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  describeKitNames,
  isKitProduct,
  kitAvailableQty,
  kitNotStockedName,
  kitPurchaseAsk,
  withoutKits,
} from "../src/lib/products/kitStock.ts";
import { formatRpcError } from "../src/lib/forms/rpcErrors.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const MIGRATION = "supabase/migrations/20261227100000_kit_other_paths.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const RAW = "kit_not_stocked: Aren Ag Eiffel — birləşmiş məhsuldur (komplekt), öz anbar qalığı yoxdur; onun tərkib hissələrini seçin";

test("a kit is recognised and left out of stock pickers", () => {
  assert.equal(isKitProduct({ is_composite: true }), true);
  assert.equal(isKitProduct({ is_composite: null }), false);
  assert.equal(isKitProduct(null), false);
  const list = [{ id: "a", is_composite: false }, { id: "k", is_composite: true }, { id: "b" }];
  assert.deepEqual(withoutKits(list).map((p) => p.id), ["a", "b"]);
});

test("the database refusal names the kit, in the user's language", () => {
  assert.equal(kitNotStockedName(RAW), "Aren Ag Eiffel");
  assert.equal(kitNotStockedName("insufficient_stock: x"), null);
  const t = (key, params) => translate(enMessages, key, params);
  assert.equal(formatRpcError(RAW, t), "Aren Ag Eiffel is a combined product (kit). It has no stock of its own: choose its components instead.");
  // Never mistaken for a stock shortage.
  assert.doesNotMatch(formatRpcError(RAW, t), /Insufficient stock/);
});

test("kits a warehouse can give: the fewest whole kits the components allow", () => {
  assert.equal(kitAvailableQty([{ quantity: 1, stock: 10 }, { quantity: 2, stock: 9 }]), 4);
  assert.equal(kitAvailableQty([{ quantity: 1, stock: 3 }, { quantity: 0, stock: 2 }]), 2);
  assert.equal(kitAvailableQty([{ quantity: 0.5, stock: 1.5 }]), 3);
  assert.equal(kitAvailableQty([{ quantity: 1, stock: -2 }]), 0);
  assert.equal(kitAvailableQty([]), 0);
});

test("names in a refusal: unique, at most five, then +N", () => {
  assert.equal(describeKitNames(["A", "B", "A", " "]), "A, B");
  assert.equal(describeKitNames(["1", "2", "3", "4", "5", "6", "7"]), "1, 2, 3, 4, 5 +2");
  assert.match(kitPurchaseAsk("Aren Ag Eiffel"), /"Aren Ag Eiffel" is a combined product \(kit\).*components/);
});

test("texts exist in az, en and ru", () => {
  for (const messages of [azMessages, enMessages, ruMessages]) {
    for (const key of ["rpcErrors.kitNotStocked", "initialBalance.errors.kitLines"]) {
      assert.notEqual(translate(messages, key), key, key);
    }
    assert.match(translate(messages, "rpcErrors.kitNotStocked", { name: "K" }), /^K/);
    assert.match(translate(messages, "initialBalance.errors.kitLines", { items: "K1" }), /K1/);
  }
});

test("pickers and actions: purchases, opening balance, production, consignment, assistant", () => {
  const purchase = read("src/modules/purchases/components/PurchaseForm.tsx");
  assert.match(purchase, /products=\{stockProductList\}/);
  assert.equal((purchase.match(/if \(isKitProduct\(product\)\) \{\n\s+showToastError\(t\("rpcErrors\.kitNotStocked"/g) || []).length, 2);
  assert.match(read("src/modules/purchases/components/PurchaseLinesGrid.tsx"), /where=\{PURCHASABLE_PRODUCTS\}/);
  assert.match(read("src/modules/inventory/components/InitialBalanceForm.tsx"), /const products = useMemo\(\(\) => withoutKits\(catalogProducts\)/);
  const ib = read("src/modules/inventory/actions/initialBalance.ts");
  assert.equal((ib.match(/await kitLinesError\(admin, /g) || []).length, 2, "save and post refuse kit lines");
  assert.match(ib, /\.eq\("is_composite", true\)/);
  assert.match(read("src/modules/production/actions/production.ts"), /\.not\("is_composite", "is", true\)/);
  assert.match(read("src/modules/production/lib/warehouseProductCatalog.ts"), /\.not\("is_composite", "is", true\)/);
  const consignment = read("src/modules/consignment/actions/consignment.ts");
  // CONS-1: the Returns screen puts kits back as components through create_consignment_return_atomic.
  assert.match(consignment, /admin\.rpc\("create_consignment_return_atomic"/);
  assert.doesNotMatch(consignment, /adjustProductStockAtWarehouse/);
  assert.equal((consignment.match(/await consignmentSourceStock\(admin, /g) || []).length, 2);
  const assistant = read("src/lib/assistant/proposeServer.ts");
  assert.match(assistant, /if \(purchase && isKitProduct\(/);
  assert.match(assistant, /resolveLines\(ctx\.db, a\.lines, kind === "purchase_draft"\)/);
});

test("migration: stock_move refuses a kit, consignment explodes it, one self-contained file", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.stock_move\(/);
  assert.match(sql, /'kit_not_stocked: %s — /);
  assert.match(sql, /IF v_mode = 'reverse' THEN\n\s+RETURN NULL;/);
  assert.doesNotMatch(sql, /IF v_product\.svc OR v_product\.kit/, "the old silent skip is gone");
  for (const fn of ["_product_is_kit", "_stock_parts", "consignment_adjust_warehouse_stock", "create_consignment_dispatch_atomic", "settle_consignment_partner_atomic"]) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(`), fn);
  }
  assert.equal((sql.match(/FROM public\._stock_parts\(v_product_id, /g) || []).length, 2, "dispatch and return write component movements");
  assert.match(sql, /v_demand := public\._stock_demand_add\(v_demand, v_product_id, v_warehouse_id, v_quantity\);/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\._stock_parts\(uuid, numeric\) FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(sql, /\\i|\\ir|BEGIN;|COMMIT;/, "no includes or transaction control: runs as one file in the SQL editor");
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/kit_other_paths\.sql/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261227100000_kit_other_paths/);
});
