import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { azMessages as az } from "../src/i18n/messages/az.ts";
import { enMessages as en } from "../src/i18n/messages/en.ts";
import { ruMessages as ru } from "../src/i18n/messages/ru.ts";

test("opening balances: the partner tables are labelled as customers and suppliers, not products", () => {
  const page = readFileSync(new URL("../src/modules/accounting/components/OpeningBalancesPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /forms\.productName|importHeaders\.sku|products\.empty/);
  assert.match(page, /<PartnerBalanceTable kind="customer" rows=\{customers\}/);
  assert.match(page, /<PartnerBalanceTable kind="supplier" rows=\{suppliers\}/);
  for (const key of ["customerCode", "customerName", "noCustomers", "supplierCode", "supplierName", "noSuppliers"]) {
    assert.ok(page.includes(`finance.openingBalances.${key}`), key);
    for (const messages of [az, en, ru]) assert.ok(messages.finance.openingBalances[key], key);
  }
  assert.equal(az.finance.openingBalances.customerName, "Müştəri adı");
  assert.equal(az.finance.openingBalances.supplierName, "Təchizatçı adı");
});
