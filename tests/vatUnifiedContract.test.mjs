// VAT-U4: with VAT_UNIFIED a sales or purchase invoice keeps a plain, optional contract link (no official
// section): the field lists the party's contracts and creates one in place, the sales draft carries
// contract_id to the database (checked there: supabase/tests/vat_unified_contract.sql), and the print, the
// PDF / Excel file and the delivery act show it. No "rəsmi" wording.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contractOption, contractRefText, partyCanHaveContract } from "../src/lib/finance/contractRef.ts";
import { invoiceExportLabels, saleToExportDoc, purchaseToExportDoc } from "../src/lib/export/invoiceExport.ts";
import { buildInvoiceLayout } from "../src/lib/export/invoiceLayout.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";
import { BRANDING, plainSaleFixture, purchaseFixture } from "./fixtures/invoiceExportFixtures.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const az = invoiceExportLabels((key, params) => translate(azMessages, key, params));
const options = { mode: "unofficial", locale: "en-GB" };

test("contract text: number and dd.mm.yyyy date; nothing without a number", () => {
  assert.equal(contractRefText({ contract_number: "MQ-2026-001", contract_date: "2026-12-04" }), "MQ-2026-001 · 04.12.2026");
  assert.equal(contractRefText({ contract_number: "MQ-7", contract_date: null }), "MQ-7");
  assert.equal(contractRefText({ contract_number: "  ", contract_date: "2026-12-04" }), null);
  assert.equal(contractRefText(null), null);
});

test("contract list row: number, then date and title", () => {
  assert.deepEqual(contractOption({ id: "k1", contract_number: "MQ-1", contract_date: "2026-01-15", title: "Laminat tədarükü" }), {
    value: "k1",
    label: "MQ-1",
    hint: "15.01.2026 · Laminat tədarükü",
  });
  assert.deepEqual(contractOption({ id: "k2", contract_number: "MQ-2" }), { value: "k2", label: "MQ-2" });
});

test("only a company with a VÖEN can have a contract (as the database trigger says)", () => {
  assert.equal(partyCanHaveContract({ entity_type: "legal", voen: "1700000001" }), true);
  assert.equal(partyCanHaveContract({ entity_type: "legal", voen: " " }), false);
  assert.equal(partyCanHaveContract({ entity_type: "physical", voen: "1700000001" }), false);
  assert.equal(partyCanHaveContract(null), false);
});

test("the file shows the contract under VAT_UNIFIED, last in the info block; not with the flag off", () => {
  const ctx = { branding: BRANDING, vatUnified: true, contractRef: "MQ-1 · 04.12.2026" };
  for (const doc of [saleToExportDoc(plainSaleFixture(), ctx), purchaseToExportDoc(purchaseFixture(), ctx)]) {
    const layout = buildInvoiceLayout(doc, az, options);
    const last = layout.infoFields.at(-1);
    assert.equal(last.key, "contract");
    assert.equal(last.label, "Müqavilə");
    assert.equal(last.value.text, "MQ-1 · 04.12.2026");
  }
  const off = buildInvoiceLayout(saleToExportDoc(plainSaleFixture(), { branding: BRANDING, contractRef: "MQ-1" }), az, options);
  assert.ok(!off.infoFields.some((f) => f.key === "contract"));
  const none = buildInvoiceLayout(saleToExportDoc(plainSaleFixture(), { branding: BRANDING, vatUnified: true }), az, options);
  assert.ok(!none.infoFields.some((f) => f.key === "contract"));
});

test("texts exist in az, en and ru, and none says rəsmi", () => {
  const keys = [
    "invoice.contract.label",
    "invoice.contract.placeholder",
    "invoice.contract.noneYet",
    "invoice.contract.companiesOnly",
    "invoice.contract.new",
    "invoice.contract.selectPartyFirst.sale",
    "invoice.contract.selectPartyFirst.purchase",
    "print.contract",
    "invoiceTools.export.fields.contract",
    "deliveryAct.warnings.no_contract_company",
  ];
  for (const m of [azMessages, enMessages, ruMessages]) {
    for (const key of keys) {
      const text = translate(m, key);
      assert.notEqual(text, key, key);
      assert.doesNotMatch(text, /rəsmi|official|официальн/i, key);
    }
  }
});

test("the forms show the contract field under the flag and the sales draft carries contract_id", () => {
  const sale = read("src/modules/sales/components/InvoiceForm.tsx");
  assert.match(sale, /<InvoiceContractField\s+transactionType="sale"/);
  // VAT-U5 added the invoice rate and price mode next to it.
  assert.match(sale, /vat_override_reason: vatReduced \? vatReason : null,\s*contract_id: contractId,\s*\}\s*: \{\}\),/);
  assert.match(sale, /setContractId\(sale\.contract_id \?\? null\)/);
  const purchase = read("src/modules/purchases/components/PurchaseForm.tsx");
  assert.match(purchase, /<InvoiceContractField\s+transactionType="purchase"/);
  assert.match(purchase, /contract_id: contractId,/);
  const field = read("src/components/finance/InvoiceContractField.tsx");
  assert.match(field, /ContractQuickCreateModal/);
  assert.match(field, /LookupFieldView/);
  assert.doesNotMatch(field, /<select/);
});

test("print and files look the contract up under the flag; the migration stores it with the totals", () => {
  assert.match(read("src/hooks/useInvoicePrint.ts"), /fetchContractById\(data\.contractId\)/);
  assert.match(read("src/components/print/InvoicePrintLayout.tsx"), /data\.vatUnified && data\.contractRef/);
  assert.match(read("src/modules/purchases/components/PurchasePrintTemplate.tsx"), /vatUnified && purchase\.contract_ref/);
  assert.match(read("src/components/invoices/useInvoiceExport.tsx"), /contractRefOf\(sale\.contract_id, vatUnified\)/);
  const sql = read("supabase/migrations/20261223100000_vat_unified_contract.sql");
  assert.match(sql, /contract_id = CASE WHEN v_has_contract THEN v_contract ELSE contract_id END/);
  assert.match(sql, /contract_party_mismatch/);
});
