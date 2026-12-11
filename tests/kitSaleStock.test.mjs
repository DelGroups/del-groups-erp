// KIT-3: a sales invoice checks kits through their components, per warehouse and over all its lines; a posted kit
// sale keeps its composition. The database side is checked by supabase/tests/kit_sale_snapshot.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseStockShortage, saleAvailable, saleShortageMessage, saleStockShortages } from "../src/lib/sales/saleStock.ts";
import { collectSaleSubmitPreflightIssues, validateSaleInvoiceLines } from "../src/lib/forms/documentPreflight.ts";
import { formatRpcError } from "../src/lib/forms/rpcErrors.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const t = (key, params) => translate(enMessages, key, params);
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [SEAT, BASE, KIT, SERVICE, POLY] = [1, 2, 3, 4, 5].map(uuid);
const [A, B] = [uuid(11), uuid(12)];

const product = (id, over = {}) => ({ id, code: "C", name: id, unit: "Ədəd", isKit: false, isService: false, isPolywood: false, totalStock: 0, components: [], ...over });
// A chair = 1 base + 2 seats. Warehouse A (default): 10 bases, 8 seats; B: 1 base, 100 seats.
const data = (over = {}) => ({
  products: {
    [SEAT]: product(SEAT, { code: "EIF", name: "Seat" }),
    [BASE]: product(BASE, { code: "ARN", name: "Base" }),
    [KIT]: product(KIT, { name: "Chair", isKit: true, components: [{ productId: BASE, quantity: 1 }, { productId: SEAT, quantity: 2 }] }),
    [SERVICE]: product(SERVICE, { isService: true }),
    [POLY]: product(POLY, { isPolywood: true, totalStock: 7 }),
  },
  stock: { [`${BASE}:${A}`]: 10, [`${SEAT}:${A}`]: 8, [`${BASE}:${B}`]: 1, [`${SEAT}:${B}`]: 100 },
  held: {},
  warehouses: { [A]: "Baku", [B]: "Ganja" },
  defaultWarehouseId: A,
  ...over,
});
const line = (product_id, quantity, warehouse_id = A, over = {}) => ({ id: `${product_id}-${quantity}`, product_id, quantity, warehouse_id, product_name: "x", ...over });

test("a kit's availability is the whole kits its components allow in that warehouse", () => {
  assert.equal(saleAvailable(data(), KIT, A), 4);
  assert.equal(saleAvailable(data(), KIT, B), 1);
  assert.equal(saleAvailable(data(), KIT, null), 4, "no warehouse: the default one");
  assert.equal(saleAvailable(data(), SEAT, B), 100);
  assert.equal(saleAvailable(data(), SERVICE, A), null, "a service has no limit");
  assert.equal(saleAvailable(data(), POLY, B), 7, "Polywood: all warehouses, as posting checks it");
  assert.equal(saleAvailable(data(), uuid(99), A), null, "not loaded");
  assert.equal(saleAvailable(null, KIT, A), null);
});

test("the demand of kits and loose components adds up over the lines, per warehouse", () => {
  assert.deepEqual(saleStockShortages(data(), [line(KIT, 3), line(SEAT, 2)]), []);
  const short = saleStockShortages(data(), [line(KIT, 3), line(SEAT, 3), line(SEAT, 50, B)]);
  assert.equal(short.length, 1);
  assert.deepEqual(
    { ...short[0], lineIds: short[0].lineIds.length },
    { productId: SEAT, warehouseId: A, needed: 9, lineIds: 2, fromKit: true, code: "EIF", name: "Seat", unit: "Ədəd", warehouseName: "Baku", available: 8 }
  );
  assert.equal(saleShortageMessage(t, short[0]), "EIF Seat: “Baku” has 8 Ədəd, 9 Ədəd needed");
  assert.deepEqual(saleStockShortages(data(), [line(SERVICE, 5), line(POLY, 99, A, { polywood_sale_mode: "linear_m" }), line(uuid(99), 5)]), []);
  // 8.1 − 3 × 2.7: floating point is not a shortage.
  assert.deepEqual(saleStockShortages(data({ stock: { [`${SEAT}:${A}`]: 8.1 } }), [line(SEAT, 2.7), { ...line(SEAT, 2.7), id: "b" }, { ...line(SEAT, 2.7), id: "c" }]), []);
});

test("amending a posted invoice: what it took counts as available to it", () => {
  const sold = data({ stock: { [`${BASE}:${A}`]: 6, [`${SEAT}:${A}`]: 0 }, held: { [`${BASE}:${A}`]: 4, [`${SEAT}:${A}`]: 8 } });
  assert.equal(saleAvailable(sold, KIT, A), 4);
  assert.deepEqual(saleStockShortages(sold, [line(KIT, 4)]), []);
  assert.equal(saleStockShortages(sold, [line(KIT, 5)])[0].needed, 10);
});

test("the invoice form refuses the shortage by name, and not a kit for its own zero stock", () => {
  const items = [line(KIT, 3), line(SEAT, 3)];
  const issue = validateSaleInvoiceLines(items, () => Infinity, saleStockShortages(data(), items));
  assert.equal(issue.key, "invoice.stockShortage");
  assert.equal(issue.params.product, "EIF Seat");
  assert.equal(validateSaleInvoiceLines([line(KIT, 4)], () => Infinity, saleStockShortages(data(), [line(KIT, 4)])), null);
  const submit = { canSave: true, customerId: "c", items, payments: [], paidAmount: 0, grandTotal: 1, resolveAvailableStock: () => Infinity };
  assert.equal(collectSaleSubmitPreflightIssues({ ...submit, stockShortages: saleStockShortages(data(), items) }).key, "invoice.stockShortage");
  assert.equal(collectSaleSubmitPreflightIssues(submit), null);
});

test("the database's shortage reaches the user with its product, warehouse and quantities", () => {
  const raw = "Stok kifayət etmir: EIF Seat — «Baku» anbarında mövcud 8.00, tələb 9.50";
  assert.deepEqual(parseStockShortage(raw), { product: "EIF Seat", warehouse: "Baku", available: "8", needed: "9.5" });
  assert.equal(formatRpcError(raw, t), "EIF Seat: “Baku” has 8, 9.5 needed");
  assert.equal(parseStockShortage("Stok kifayət etmir."), null);
  assert.equal(formatRpcError("Stok kifayət etmir.", t), translate(enMessages, "rpcErrors.insufficientStock"));
  assert.match(formatRpcError("consignment_invoice_locked: x", t), /consignment settlement/);
});

test("texts exist in az, en and ru", () => {
  for (const messages of [azMessages, enMessages, ruMessages]) {
    for (const key of ["invoice.stockShortage", "invoice.salesLines.zeroPrice", "rpcErrors.consignmentInvoiceLocked"]) {
      assert.notEqual(translate(messages, key), key, key);
    }
    assert.match(translate(messages, "invoice.stockShortage", { product: "P", warehouse: "W", available: "1", needed: "2" }), /P.*W.*1.*2/);
  }
});

test("a kit keeps its price fields in the product form", () => {
  assert.match(read("src/components/products/ProductForm.tsx"), /const showPriceRows = !isServiceCategorySelected;/);
});

test("migration: the composition is written at posting and read by every reversal", () => {
  const sql = read("supabase/migrations/20270102100000_kit_sale_snapshot.sql");
  const body = (name) => sql.slice(sql.indexOf(`FUNCTION public.${name}(`), sql.indexOf("$function$;", sql.indexOf(`FUNCTION public.${name}(`)));
  assert.match(body("handle_sales_posted_inventory"), /PERFORM public\._sale_snapshot_components\(NEW\.id\)/);
  for (const name of ["_reverse_sales_invoice_posting", "restore_sale_stock"]) {
    assert.match(body(name), /public\._sale_item_parts\(si\.id\)/, name);
    assert.doesNotMatch(body(name), /product_bom|_stock_demand_add/, name);
  }
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\._sale_snapshot_components\(uuid\)/);
  assert.match(body("settle_consignment_partner_atomic"), /process_sale_fifo_cogs[\s\S]+inventory_deducted_at = v_now[\s\S]+status = 'posted'/);
});
