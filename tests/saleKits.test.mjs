// KIT-UI: kits built on the sales invoice (src/lib/sales/saleKits.ts) and where they show.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { cleanKitComponents, kitBuildable, kitParts, kitSignature, kitSum, newKitProduct, shortageElsewhere, withPendingKits } from "../src/lib/sales/saleKits.ts";
import { saleAvailable, saleStockShortages } from "../src/lib/sales/saleStock.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const product = (id, over = {}) => ({ id, code: id.toUpperCase(), name: `Name ${id}`, unit: "Ədəd", isKit: false, isService: false, isPolywood: false, totalStock: 0, components: [], ...over });

/** Seat: 10 in w1; leg: 3 in w1 and 5 in w2. */
const data = () => ({
  products: { seat: product("seat"), leg: product("leg") },
  stock: { "seat:w1": 10, "leg:w1": 3, "leg:w2": 5 },
  held: {},
  defaultWarehouseId: "w1",
  warehouses: { w1: "Əsas anbar", w2: "Mağaza" },
});
const line = (id, product_id, quantity, warehouse_id = "w1") => ({ id, product_id, quantity, warehouse_id });
const kit = { id: "kit", name: "Chair", sellPrice: 50, components: [{ productId: "seat", quantity: 1 }, { productId: "leg", quantity: 2 }] };

test("components: empty rows are left out and a repeated product is added up", () => {
  assert.deepEqual(
    cleanKitComponents([{ productId: "a", quantity: 1 }, { productId: "", quantity: 4 }, { productId: "b", quantity: 0 }, { productId: "a", quantity: 2 }]),
    [{ productId: "a", quantity: 3 }]
  );
});

test("the same kit: same components and quantities, in any order", () => {
  const a = [{ productId: "x", quantity: 1 }, { productId: "y", quantity: 2 }];
  assert.equal(kitSignature(a), kitSignature([...a].reverse()));
  assert.notEqual(kitSignature(a), kitSignature([{ productId: "x", quantity: 1 }, { productId: "y", quantity: 3 }]));
  assert.notEqual(kitSignature(a), kitSignature(a.slice(0, 1)));
});

test("sums are in cents", () => {
  assert.equal(kitSum(kit.components, (id) => ({ seat: 0.1, leg: 0.2 })[id]), 0.5);
  assert.equal(kitSum(kit.components, () => Number(undefined)), 0);
});

test("a kit without a product yet is checked like a saved one", () => {
  const stock = withPendingKits(data(), [kit]);
  assert.equal(saleAvailable(stock, "kit", "w1"), 1, "three legs are enough for one kit");
  assert.deepEqual(kitParts(stock, "kit", "w1").map((p) => [p.code, p.quantity, p.available]), [["SEAT", 1, 10], ["LEG", 2, 3]]);
  assert.equal(kitParts(stock, "seat", "w1"), null, "not a kit");
  assert.equal(kitParts(null, "kit", "w1"), null);
  const [short, ...rest] = saleStockShortages(stock, [line("l1", "kit", 1), line("l2", "leg", 2)]);
  assert.equal(rest.length, 0);
  assert.deepEqual([short.productId, short.needed, short.available], ["leg", 4, 3], "kit and loose lines together");
  assert.deepEqual(shortageElsewhere(stock, short), [{ name: "Mağaza", quantity: 5 }]);
});

test("the panel's count: whole kits in the invoice's warehouse, unknown until the stock is loaded", () => {
  assert.equal(kitBuildable(data(), kit.components, "w1"), 1);
  assert.equal(kitBuildable(data(), kit.components, "w2"), 0);
  assert.equal(kitBuildable(null, kit.components, "w1"), null);
  assert.equal(kitBuildable(data(), [{ productId: "other", quantity: 1 }], "w1"), null);
});

test("a new kit is a product of the form only, with the id it will get", () => {
  const made = newKitProduct(kit, [{ id: "seat", code: "SEAT", buy_price: 10, category: "Chairs" }, { id: "leg", code: "LEG", buy_price: 5 }]);
  assert.deepEqual([made.id, made.code, made.is_composite, made.sell_price, made.buy_price], ["kit", "SEAT-LEGx2", true, 50, 20]);
});

test("the two-tab window is gone and the product is made only when the invoice is saved", () => {
  assert.equal(existsSync(new URL("../src/components/invoices/InvoiceProductSelectorModal.tsx", import.meta.url)), false);
  const form = read("src/modules/sales/components/InvoiceForm.tsx");
  assert.doesNotMatch(form, /ProductSelectorModal/);
  assert.ok(form.indexOf("createSaleKitsAction(kitsToMake)") < form.indexOf("await submitSale({"));
  assert.match(form, /discardSaleKitsAction\(madeKits\)/);
  assert.doesNotMatch(read("src/modules/sales/components/KitBuilderDrawer.tsx"), /createSaleKitsAction/);
  const actions = read("src/lib/actions/saleKits.ts");
  for (const name of ["createSaleKitsAction", "discardSaleKitsAction"]) {
    const body = actions.slice(actions.indexOf(`function ${name}`));
    assert.match(body.slice(0, 400), /requirePermissionAction\("can_manage_products"\)/, name);
  }
});

test("components are printed under their kit line", () => {
  assert.match(read("src/modules/sales/lib/mapSaleToInvoicePrint.ts"), /kitParts: item\.kit_parts\.map\(kitPartText\)/);
  assert.match(read("src/components/print/InvoicePrintLayout.tsx"), /line\.kitParts\?\.length/);
  assert.match(read("src/lib/export/invoiceExport.ts"), /layout\.kitParts/);
  assert.match(read("src/lib/export/invoiceXlsx.ts"), /layout\.kitParts/);
});
