// I18N-1: user-visible text of the migrated modules (sales, purchases, finance/accounting, inventory/warehouse,
// partners, products) goes through src/i18n. I18N-2 adds production, expenses, CRM, consignment, HR, imports,
// polywood and core. The guard fails when NEW hardcoded Azerbaijani text appears in those folders; the
// allowlist keeps the strings that are data, not UI text.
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
  // I18N-2
  "src/modules/production",
  "src/modules/expenses",
  "src/modules/crm",
  "src/modules/consignment",
  "src/modules/hr",
  "src/modules/imports",
  "src/modules/polywood",
  "src/modules/core",
];

/** Dev-only UI labs: their sample rows are fixtures, not UI text. */
const FIXTURE_FILES = new Set([
  "src/modules/sales/components/SalesFiltersLab.tsx",
  "src/modules/purchases/components/PurchasesFiltersLab.tsx",
  "src/modules/accounting/components/debtorReports/DebtorReportsLab.tsx",
  "src/modules/accounting/components/partnerStatement/PartnerStatementLab.tsx",
  "src/modules/imports/components/ImportFormLab.tsx",
  "src/modules/imports/components/ImportPayLab.tsx",
  // Default contract / consignment terms: Azerbaijani document text saved with the document.
  "src/modules/production/lib/constants.ts",
  "src/modules/consignment/lib/types.ts",
]);

/**
 * Not migrated yet (I18N-3): shared production libraries whose messages feed src/lib/forms/rpcErrors.ts
 * patterns (the "Təhvil" pass-through, materials_pending, ...) or are imported by both client and server
 * code, so they need an error-code pass of their own. Listed here, so the guard skips them on purpose.
 */
const PENDING_FILES = new Set([
  "src/modules/production/lib/delivery.ts",
  "src/modules/production/lib/models.ts",
  "src/modules/production/lib/payloads.ts",
  "src/modules/production/lib/contractInsert.ts",
  "src/modules/production/lib/resolveProductId.ts",
  "src/modules/production/lib/materialInsert.ts",
  "src/modules/production/lib/expenseSupport.ts",
  "src/modules/polywood/lib/categoryResolver.ts",
]);

const UNITS = ["Ədəd", "Vərəq", "Şət"];
/**
 * Strings that stay: stored or compared data values (units, the default category, payment method,
 * transaction type, print sentinels, descriptions and notes written to the database, import column
 * aliases, search keywords).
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
  "src/modules/inventory/components/DamagedGoodsForm.tsx": ["Ədəd"],
  "src/modules/inventory/components/InitialBalanceForm.tsx": ["Ədəd"],
  "src/modules/inventory/components/InventoryCountDetailPage.tsx": ["Məhsul tapılmadı"],
  "src/modules/inventory/components/StockTransferNewPage.tsx": ["Ədəd"],
  "src/modules/inventory/lib/initialBalanceHelpers.ts": ["Ədəd"],
  "src/modules/inventory/lib/stockTransfer.ts": ["Ədəd"],
  "src/modules/inventory/lib/stockTransferLines.ts": ["Ədəd"],
  "src/modules/inventory/lib/stockTransferServer.ts": ["Anbarlar arası transfer — "],
  "src/components/products/ProductForm.tsx": ["Xidmət", "Ümumi", "Ədəd"],
  "src/components/products/QuickScanModal.tsx": ["Ümumi"],
  "src/components/invoices/InvoiceProductSelectorModal.tsx": ["Ədəd"],
  "src/modules/production/actions/production.ts": ["Ədəd", "İstehsalat üçün material", "İstehsalat üçün material (qismən)", "Stok çatışmır (tələb: ", ", çatışmayan: ", "İstehsalat ", "Digər", "İstehsalat satınalma tələbi: ", " (layihə ", "Çatdırılma xərci — ", "Quraşdırma xərci — "],
  "src/modules/production/components/ProductionBomPage.tsx": ["Ədəd"],
  "src/modules/production/components/ProductionInProgressPhase.tsx": ["ədəd", "Podratçı: "],
  "src/modules/production/components/ProductionOrderDetailPage.tsx": ["Ədəd"],
  "src/modules/production/components/ProductionOrderModal.tsx": ["Podratçı"],
  "src/modules/production/lib/warehouseProductCatalog.ts": ["ədəd"],
  "src/modules/crm/actions/crm.ts": ["Ədəd", "CRM layihəsi", "CRM təklifi: "],
  "src/modules/crm/components/QuotationBuilderModal.tsx": ["Ədəd"],
  "src/modules/crm/lib/api.ts": ["Ədəd"],
  "src/modules/crm/lib/pipeline.ts": ["Ədəd"],
  "src/modules/consignment/actions/consignment.ts": ["Ədəd"],
  "src/modules/consignment/components/ConsignmentDispatchNewPage.tsx": ["Ədəd"],
  "src/modules/consignment/components/ConsignmentInitialBalanceNewPage.tsx": ["Ədəd"],
  "src/modules/consignment/lib/mapConsignmentReportToInvoicePrint.ts": ["Ədəd"],
  "src/modules/polywood/actions/polywood.ts": ["Polywood hissəsi silindi"],
  "src/modules/polywood/lib/import.ts": ["məhsul kodu", "məhsul adı", "kateqoriya adı", "alt kateqoriya adı", "alış qiyməti", "satış qiyməti", "tam vərəq uzunluğu (m)", "vərəq uzunluğu", "hissə uzunluqları", "tam vərəq", "Vərəq", "Ədəd", "ölçü vahidi"],
  "src/modules/core/manifest.ts": ["müştəri", "təchizatçı"],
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

/** Whether `from` imports `target` (relative or "@/" path; the "/index" of a folder counts). */
function importsFile(from, target) {
  const want = target.replace(/\.tsx?$/, "");
  const dir = from.split("/").slice(0, -1);
  for (const m of read(from).matchAll(/from "([^"]+)"/g)) {
    const spec = m[1];
    let parts;
    if (spec.startsWith("@/")) parts = ["src", ...spec.slice(2).split("/")];
    else if (spec.startsWith(".")) {
      parts = [...dir];
      for (const seg of spec.split("/")) {
        if (seg === "..") parts.pop();
        else if (seg !== ".") parts.push(seg);
      }
    } else continue;
    const path = parts.join("/");
    if (path === want || `${path}/index` === want) return true;
  }
  return false;
}

const files = SCOPE.filter((dir) => existsSync(new URL(dir, ROOT))).flatMap((dir) => walk(dir, []));

test("the migrated folders have no new hardcoded Azerbaijani UI text", () => {
  const problems = [];
  for (const file of files) {
    if (FIXTURE_FILES.has(file) || PENDING_FILES.has(file)) continue;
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
  // A pending file that has no Azerbaijani text left is done: remove it from PENDING_FILES.
  for (const file of PENDING_FILES) assert.ok(azStrings(file).length > 0, `${file} has no hardcoded text left; remove it from PENDING_FILES`);
});

test("Azerbaijani text is unchanged: every moved string has its original az value; en and ru exist", () => {
  const originals = {
    ...JSON.parse(read("tests/fixtures/i18n1-az-originals.json")),
    ...JSON.parse(read("tests/fixtures/i18n2-az-originals.json")),
  };
  assert.ok(Object.keys(originals).length > 400);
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
    const importers = files.filter((g) => g !== f && importsFile(g, f));
    assert.ok(isAction || importers.every((g) => /^"use server";/.test(read(g))), `${f} is imported by client code`);
    assert.ok(!src.includes('"use client"'), f);
  }
  assert.ok(serverUsers.length >= 10, String(serverUsers.length));
});

test("I18N-2: the shared auth errors carry a code; their az text is unchanged and rpcErrors maps every language", async () => {
  const { ACTION_AUTH_MESSAGE_KEYS } = await import("../src/lib/auth/actionAuthCodes.ts");
  const { formatRpcError } = await import("../src/lib/forms/rpcErrors.ts");
  assert.equal(translate(azMessages, ACTION_AUTH_MESSAGE_KEYS.auth_required), "Giriş tələb olunur");
  assert.equal(translate(azMessages, ACTION_AUTH_MESSAGE_KEYS.account_inactive), "Hesabınız deaktiv edilib. Administratorla əlaqə saxlayın.");
  assert.equal(translate(azMessages, ACTION_AUTH_MESSAGE_KEYS.forbidden), "İcazəniz yoxdur");
  for (const messages of [azMessages, enMessages, ruMessages]) {
    const t = (key, params) => translate(messages, key, params);
    assert.equal(formatRpcError(t(ACTION_AUTH_MESSAGE_KEYS.forbidden), t), t("rpcErrors.forbidden"));
  }
  // The shared checks throw through actionAuthError(code); no copy keeps the old literal.
  const auth = read("src/lib/auth/serverActionAuth.ts");
  assert.match(auth, /export async function actionAuthError\(code: ActionAuthCode\)/);
  for (const file of [
    "src/lib/auth/serverActionAuth.ts",
    "src/lib/actions/finance.ts",
    "src/lib/actions/tenantModules.ts",
    "src/lib/invoices/voidInvoiceDirect.ts",
    "src/modules/documents/actions/systemFolders.ts",
    "src/modules/expenses/actions/expenses.ts",
    "src/modules/production/actions/production.ts",
    "src/modules/inventory/actions/inventoryCount.ts",
    "src/modules/inventory/actions/lots.ts",
    "src/modules/inventory/actions/stockIntegrity.ts",
  ]) {
    assert.doesNotMatch(read(file), /new ActionAuthError\("(Giriş tələb olunur|Hesabınız deaktiv|İcazəniz yoxdur)/, file);
  }
  assert.doesNotMatch(read("src/lib/auth/apiAuth.ts"), /error: "(Giriş tələb olunur|İcazəniz yoxdur)"/);
});

test("I18N-2: the server transfer library takes the request locale", () => {
  const lib = read("src/modules/inventory/lib/stockTransferServer.ts");
  assert.match(lib, /locale\?: Locale/);
  assert.doesNotMatch(lib, /next\/headers|@\/i18n\/server/);
  assert.match(read("src/app/api/inventory/transfers/route.ts"), /locale: await serverLocale\(\)/);
});
