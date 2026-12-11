// IMP-UNIT: the unit of an import line can be changed, and the manufacturer batch number is on
// every line and stays correctable after posting.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  batchEditable,
  changeLineProduct,
  lotsToCorrect,
  newLine,
  parseShipmentDraft,
  setLineBatch,
  SHIPMENT_STATUSES,
  stockQtyToCheck,
  stockUnitName,
  unitChoices,
  unitDiffers,
} from "../src/modules/imports/lib/shipment.ts";
import { receiveLines, receivingSheetPages } from "../src/modules/imports/lib/posting.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const product = (extra = {}) => ({ id: "p1", code: "A-1", name: "Vida", unit: "Ədəd", sheetLengthM: null, ...extra });

test("unit choices: the line's unit and the product's first, then the usual ones, none twice", () => {
  assert.deepEqual(unitChoices("Ədəd", "Ədəd"), ["Ədəd", "Qutu", "Paket", "Dəst", "Kq", "Litr", "Metr", "m²", "Vərəq"]);
  assert.deepEqual(unitChoices("vərəq", "Rulon").slice(0, 2), ["Rulon", "vərəq"]);
  assert.equal(unitChoices("vərəq", null).filter((u) => u.toLocaleLowerCase("az") === "vərəq").length, 1);
  assert.equal(unitChoices("Kvadrat Metr", null).includes("m²"), false, "the same unit under another name");
  assert.equal(unitChoices(null, null).length, 9);
});

test("a new line takes the product's unit, a changed one is kept, another product resets it", () => {
  const line = { ...newLine(product(), 10), purchaseUnit: "Paket" };
  assert.equal(newLine(product(), 10).purchaseUnit, "Ədəd");
  assert.equal(parseShipmentDraft({ lines: [line] }).lines[0].purchaseUnit, "Paket", "saved as chosen");
  assert.equal(changeLineProduct(line, product({ id: "p2", unit: "Kq" })).purchaseUnit, "Kq");
});

test("another unit than the stock unit: check the stock quantity until it is converted", () => {
  const line = { ...newLine(product(), 10), purchaseUnit: "Paket" };
  assert.equal(unitDiffers(line, product()), true);
  assert.equal(stockQtyToCheck(line, product()), true, "10 packs, 10 pieces");
  assert.equal(stockQtyToCheck({ ...line, qtyStock: 500 }, product()), false, "converted");
  assert.equal(stockQtyToCheck({ ...line, purchaseUnit: "ədəd" }, product()), false, "the same unit");
  assert.equal(stockQtyToCheck(line, product({ sheetLengthM: 4 })), false, "sheets are kept in metres");
});

test("quantities in stock are named in the product's unit, bought ones in the line's", () => {
  const line = { ...newLine(product(), 10), key: "l1", purchaseUnit: "Paket", qtyStock: 500 };
  const draft = { ...parseShipmentDraft({}), defaultWarehouseId: "w1", lines: [line] };
  const products = new Map([["p1", product()]]);
  assert.equal(stockUnitName(line, product()), "Ədəd");
  assert.equal(stockUnitName(line, undefined), "Paket", "unknown product");
  const [receive] = receiveLines(draft, products, []);
  assert.deepEqual([receive.purchaseUnit, receive.stockUnitName], ["Paket", "Ədəd"]);
  const [row] = receivingSheetPages([{ shipmentLineId: "l1", warehouseId: "w1", qtyStock: 500 }], draft, products)[0].rows;
  assert.deepEqual([row.qtyPurchase, row.purchaseUnit, row.qtyStock, row.stockUnitName], [10, "Paket", 500, "Ədəd"]);
});

test("the batch number of a line keeps its other lot fields", () => {
  const line = newLine(product());
  assert.equal(setLineBatch(line, null), line);
  assert.deepEqual(setLineBatch(line, "B-7").lot, { lotNo: null, mfgDate: null, expDate: null, supplierBatchNo: "B-7" });
  const planned = { ...line, lot: { lotNo: "L-1", supplierBatchNo: "B-7", mfgDate: null, expDate: "2027-01-01" } };
  assert.deepEqual(setLineBatch(planned, null).lot, { lotNo: "L-1", supplierBatchNo: null, mfgDate: null, expDate: "2027-01-01" });
});

test("after posting: every status but draft and cancelled; only the shipment's lots with the old or no number", () => {
  assert.deepEqual(SHIPMENT_STATUSES.filter(batchEditable), ["confirmed", "cleared", "partially_received", "received", "closed"]);
  const lot = (id, supplierBatchNo, importShipmentId = "s1") => ({ id, supplierBatchNo, importShipmentId });
  const lots = [lot("old", "B-7"), lot("empty", null), lot("own", "X-1"), lot("done", "B-8"), lot("other", "B-7", "s2")];
  assert.deepEqual(lotsToCorrect(lots, "s1", "B-7", "B-8"), ["old", "empty"]);
});

test("the batch correction writes the batch number only, through the lot card's edit path", () => {
  const action = read("src/modules/imports/actions/lineBatches.ts");
  assert.deepEqual(action.match(/\.update\([^)]*\)/g), [".update({ supplier_batch_no: p.next })"]);
  assert.match(action, /can_manage_imports/);
  assert.match(action, /module: "INVENTORY"/, "audit_logs.module allows only a few names");
  const lot = read("src/modules/inventory/actions/lotBatch.ts");
  assert.match(lot, /requirePermissionAction\("can_manage_lots"\)/);
  assert.match(lot, /rpc\("lot_update", \{ p_lot_id: id, p_fields: \{ supplier_batch_no: supplierBatchNo \}/);
});

test("both forms show the unit and the batch; the other lot columns stay behind LOT_TRACKING", () => {
  assert.match(read("src/modules/imports/components/ImportLinesGrid.tsx"), /filter\(\(c\) => c\.key === "supplierBatchNo"\)/);
  const form = read("src/modules/imports/components/ImportFormScreen.tsx");
  assert.match(form, /"qtyPurchase", "purchaseUnit", "qtyStock"/);
  assert.match(form, /setLineBatch\(l,/);
});
