// TYPES-2 (inventory, crm, consignment, contracts): the real problems the type check found
// there, each pinned by a test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { parseCrmConfig, DEFAULT_CRM_CONFIG } from "../src/modules/crm/lib/config.ts";
import { toJson } from "../src/lib/supabase/json.ts";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const generated = read("src/types/supabase.generated.ts");

test("the unused consignment invoice form is gone (it called post_sale with arguments it does not have)", () => {
  assert.ok(!existsSync(new URL("src/modules/consignment/components/ConsignmentInvoiceForm.tsx", root)));
  const postSale = generated.slice(generated.indexOf("      post_sale: {"), generated.indexOf("      post_sale_cogs_journal: {"));
  assert.doesNotMatch(postSale, /p_payments|p_delivery_fee|p_delivery_address/, "post_sale never had these arguments");
  assert.doesNotMatch(read("scripts/ui-guard-allowlist.json"), /ConsignmentInvoiceForm/);
});

test("the new stock transfer page passes its title to ERPPage as pageTitle", () => {
  // ERPPage reads pageTitle; title was ignored and the page showed no heading.
  const page = read("src/modules/inventory/components/StockTransferNewPage.tsx");
  assert.match(page, /<ERPPage\s+pageTitle=\{t\("stockTransfer\.pageTitle"\)\}/);
  assert.doesNotMatch(page, /<ERPPage\s+title=/);
});

test("approving a warehouse slip syncs the status only to sales and purchases", () => {
  // A production slip used to fall through to the purchases table with a production id.
  const slips = read("src/modules/inventory/actions/warehouseSlips.ts");
  assert.match(slips, /slip\.source_type === "sale" \|\| slip\.source_type === "purchase"/);
});

test("crm settings are plain JSON for system_settings.value", () => {
  const config = parseCrmConfig({ ...DEFAULT_CRM_CONFIG, quote_prefix: "QT-" });
  assert.deepEqual(toJson(config), config);
  const settings = read("src/modules/crm/lib/config.ts");
  assert.match(settings, /export type CrmConfig = \{/);
  assert.match(settings, /export type CrmPipelineStage = \{/);
});

test("deal updates and quotation items are typed against the deals / quotations tables", () => {
  const crm = read("src/modules/crm/actions/crm.ts");
  assert.match(crm, /const patch: TablesUpdate<"deals"> = \{/);
  assert.match(crm, /const update: TablesUpdate<"deals"> = \{\};/);
  assert.equal((crm.match(/items_json: toJson\(items\)/g) || []).length, 2);
});

test("consignment jsonb payloads go through toJson", () => {
  const consignment = read("src/modules/consignment/actions/consignment.ts");
  // Dispatch, settlement and (CONS-1) the return, whose document the database now writes.
  assert.equal((consignment.match(/p_payload: toJson\(\{/g) || []).length, 3);
});

test("the stock valuation on the warehouses page treats a missing stock or price as zero", () => {
  const page = read("src/modules/inventory/components/WarehousesPage.tsx");
  assert.match(page, /\(p\.stock \?\? 0\) \* \(p\.buy_price \?\? 0\)/);
});
