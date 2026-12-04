// I18N-1: user-visible text of the migrated modules (sales, purchases, finance/accounting, inventory/warehouse,
// partners, products) goes through src/i18n. The guard fails when NEW hardcoded Azerbaijani text appears in
// those folders; the allowlist keeps the strings that are data, not UI text. The rest of src is I18N-2.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import ts from "typescript";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";
import { translate } from "../src/i18n/translate.ts";

const ROOT = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), "utf8").replace(/\r\n/g, "\n");

/** The migrated folders (I18N-1). */
const SCOPE = [
  "src/modules/sales",
  "src/modules/purchases",
  "src/modules/accounting",
  "src/modules/inventory",
  "src/app/sales",
  "src/app/purchases",
  "src/app/finance",
  "src/app/cash-bank",
  "src/app/inventory",
  "src/app/inventory-audit",
  "src/app/warehouse",
  "src/app/warehouses",
  "src/app/customers",
  "src/app/suppliers",
  "src/app/products",
  "src/components/customers",
  "src/components/invoices",
  "src/components/inventory",
  "src/components/partners",
  "src/components/payments",
  "src/components/products",
  "src/components/suppliers",
  "src/components/warehouse",
];

/** Dev-only UI labs: their sample rows are fixtures, not UI text. */
const FIXTURE_FILES = new Set([
  "src/modules/sales/components/SalesFiltersLab.tsx",
  "src/modules/purchases/components/PurchasesFiltersLab.tsx",
  "src/modules/accounting/components/debtorReports/DebtorReportsLab.tsx",
  "src/modules/accounting/components/partnerStatement/PartnerStatementLab.tsx",
]);

const UNITS = ["Ədəd", "Vərəq", "Şət"];
/**
 * Strings that stay: stored or compared data values (units, the default category, payment method,
 * transaction type, print sentinels, notes written to the database), shared auth sentinels matched by
 * src/lib/forms/rpcErrors.ts, and the server transfer library that the client barrel also imports
 * (next/headers cannot go there; I18N-2 gives it a locale parameter).
 */
const ALLOW = {
  "src/modules/sales/components/InvoiceForm.tsx": ["Nəğd", ...UNITS],
  "src/modules/sales/lib/fetchSales.ts": ["Ədəd", "Əsas Anbar"],
  "src/modules/sales/lib/mapSaleToInvoicePrint.ts": ["Kəsim", "Ədəd"],
  "src/modules/sales/lib/recordSalePayment.ts": ["Satış fakturası "],
  "src/modules/sales/lib/resolveInvoiceLinePrice.ts": UNITS,
  "src/modules/sales/lib/submitSale.ts": ["Ədəd"],
  "src/modules/purchases/components/PurchaseForm.tsx": ["Ədəd"],
  "src/modules/purchases/components/QuickAddProductModal.tsx": ["Ümumi", "Ədəd"],
  "src/modules/purchases/lib/fetchPurchases.ts": ["Ədəd"],
  "src/modules/purchases/lib/recordPurchasePayment.ts": ["Alış fakturası "],
  "src/modules/purchases/lib/submitPurchase.ts": ["Ədəd"],
  "src/modules/accounting/components/cashTransfers/CashTransferDetailPage.tsx": ["Mədaxil"],
  "src/modules/accounting/components/FinancialReportView.tsx": ["Mədaxil"],
  "src/modules/accounting/lib/fetchFinancialReport.ts": ["Digər", "Mədaxil"],
  "src/modules/inventory/actions/initialBalance.ts": ["Ədəd"],
  "src/modules/inventory/actions/inventoryCount.ts": ["İcazəniz yoxdur"],
  "src/modules/inventory/actions/lots.ts": ["İcazəniz yoxdur"],
  "src/modules/inventory/actions/stockIntegrity.ts": ["İcazəniz yoxdur"],
  "src/modules/inventory/components/DamagedGoodsForm.tsx": ["Ədəd"],
  "src/modules/inventory/components/InitialBalanceForm.tsx": ["Ədəd"],
  "src/modules/inventory/components/InventoryCountDetailPage.tsx": ["Məhsul tapılmadı"],
  "src/modules/inventory/components/StockTransferNewPage.tsx": ["Ədəd"],
  "src/modules/inventory/lib/initialBalanceHelpers.ts": ["Ədəd"],
  "src/modules/inventory/lib/stockTransfer.ts": ["Ədəd"],
  "src/modules/inventory/lib/stockTransferLines.ts": ["Ədəd"],
  "src/modules/inventory/lib/stockTransferServer.ts": [
    "Anbarları seçin",
    "Çıxış və giriş anbarı eyni ola bilməz",
    "Ən azı bir sətir əlavə edin",
    ": transfer miqdarı mövcud qalıqdan çoxdur",
    "Transfer sənədi yaradılmadı",
    "Anbarlar arası transfer — ",
    "Transfer tamamlanmadı",
  ],
  "src/components/products/ProductForm.tsx": ["Xidmət", "Ümumi", "Ədəd"],
  "src/components/products/QuickScanModal.tsx": ["Ümumi"],
  "src/components/invoices/InvoiceProductSelectorModal.tsx": ["Ədəd"],
};

const AZ = /[əƏıİöÖüÜğĞçÇşŞ]/;

function walk(dir, out) {
  for (const name of readdirSync(new URL(dir, ROOT))) {
    const path = `${dir}/${name}`;
    if (statSync(new URL(path, ROOT)).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

/** Azerbaijani text in string literals, template parts and JSX text; not comments, imports or console calls. */
function azStrings(path) {
  const src = read(path);
  if (!AZ.test(src)) return [];
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const skip = (node) => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) return true;
      if (ts.isCallExpression(p) && /^console\./.test(p.expression.getText(sf))) return true;
    }
    // A manifest's `label` stays as the fallback when the entry has a labelKey.
    const prop = node.parent;
    if (prop && ts.isPropertyAssignment(prop) && prop.name.getText(sf) === "label" && ts.isObjectLiteralExpression(prop.parent)) {
      return prop.parent.properties.some((p) => p.name && p.name.getText(sf) === "labelKey");
    }
    return false;
  };
  const visit = (node) => {
    let text = null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) text = node.text;
    else if (ts.isJsxText(node)) text = node.text.trim();
    if (text && AZ.test(text) && !skip(node)) {
      found.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

const files = SCOPE.filter((dir) => existsSync(new URL(dir, ROOT))).flatMap((dir) => walk(dir, []));

test("the migrated folders have no new hardcoded Azerbaijani UI text", () => {
  const problems = [];
  for (const file of files) {
    if (FIXTURE_FILES.has(file)) continue;
    const allowed = new Set(ALLOW[file] ?? []);
    for (const hit of azStrings(file)) {
      if (!allowed.has(hit.text)) problems.push(`${file}:${hit.line} ${JSON.stringify(hit.text)}`);
    }
  }
  assert.deepEqual(problems, [], "Move these strings to src/i18n (az, en, ru) and use t()/serverT()/clientT():\n" + problems.join("\n"));
});

test("the allowlist has no stale entries", () => {
  for (const [file, strings] of Object.entries(ALLOW)) {
    assert.ok(files.includes(file), `${file} is not in the scanned folders`);
    const present = new Set(azStrings(file).map((h) => h.text));
    for (const s of strings) assert.ok(present.has(s), `${file}: ${JSON.stringify(s)} is no longer there; remove it from ALLOW`);
  }
  for (const file of FIXTURE_FILES) assert.ok(files.includes(file), `${file} is not in the scanned folders`);
});

test("Azerbaijani text is unchanged: every moved string has its original az value; en and ru exist", () => {
  const originals = JSON.parse(read("tests/fixtures/i18n1-az-originals.json"));
  assert.ok(Object.keys(originals).length > 200);
  for (const [key, az] of Object.entries(originals)) {
    assert.equal(translate(azMessages, key), az, `az ${key}`);
    for (const [lang, messages] of [["en", enMessages], ["ru", ruMessages]]) {
      const value = translate(messages, key);
      assert.notEqual(value, key, `${lang} ${key} missing`);
      assert.ok(value.trim().length > 0, `${lang} ${key} empty`);
      // Same placeholders in every language.
      const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
      assert.equal(ph(value), ph(az), `${lang} ${key} placeholders`);
    }
    assert.ok(!/[А-Яа-я]/.test(translate(enMessages, key)), `en ${key} has Cyrillic`);
  }
});

test("server actions read the request locale; browser helpers read the locale cookie", () => {
  const server = read("src/i18n/server.ts");
  assert.match(server, /from "next\/headers"/);
  assert.match(server, /LOCALE_COOKIE/);
  const client = read("src/i18n/client.ts");
  assert.doesNotMatch(client, /next\/headers/);
  assert.match(client, /document\.cookie/);
  // next/headers must not reach the client bundle: files that import @/i18n/server are server actions or
  // libraries only server actions import.
  const serverUsers = files.filter((f) => read(f).includes('from "@/i18n/server"'));
  for (const f of serverUsers) {
    const src = read(f);
    const isAction = /^"use server";/.test(src);
    const lib = f.replace(/\.ts$/, "").split("/").pop();
    const importers = files.filter((g) => g !== f && read(g).includes(`/${lib}"`));
    assert.ok(isAction || importers.every((g) => /^"use server";/.test(read(g))), `${f} is imported by client code`);
    assert.ok(!src.includes('"use client"'), f);
  }
  assert.ok(serverUsers.length >= 10, String(serverUsers.length));
});
