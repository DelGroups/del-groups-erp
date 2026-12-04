// VAT-2: VAT settlement. The journal preview and limits the page uses, the form validation, the error-code
// mapping, the flag and route gates, the migration's promises and the texts in az / en / ru. The database
// behaviour is checked by supabase/tests/vat_settlement.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  VAT_ERROR_CODES,
  VAT_SETTLEMENT_KINDS,
  isVatSettlementKind,
  parseVatMoney,
  sortVatMonths,
  validateVatSettlementForm,
  vatErrorKey,
  vatMonthTotals,
  vatPeriodMonth,
  vatSettlementDefault,
  vatSettlementLimit,
  vatSettlementLines,
} from "../src/lib/finance/vatSettlement.ts";
import { isVatGlEnabled } from "../src/lib/features/vatGl.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";
import { SHELL_EXTRA_ITEMS, extraItemsFor, visibleSections, withExtraItems } from "../src/lib/shell/shell.ts";
import { getRequiredPermission } from "../src/lib/auth/routePermissions.ts";
import { crumbLabel } from "../src/lib/navigation/breadcrumbs.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const CODES = { vatOutput: "521.01", vatInput: "241.01", deposit: "223.04" };
const JAN = { openPayable: 180, openReceivable: 50 };

test("kinds: offset and pay to budget only (refund is later)", () => {
  assert.deepEqual([...VAT_SETTLEMENT_KINDS], ["offset", "pay_budget"]);
  assert.equal(isVatSettlementKind("offset"), true);
  assert.equal(isVatSettlementKind("refund"), false);
  assert.equal(isVatSettlementKind(null), false);
});

test("journal: offset Dt 521.01 / Kt 241.01, pay Dt 521.01 / Kt the deposit sub-account; every entry balances", () => {
  assert.deepEqual(vatSettlementLines("offset", 50, CODES), [
    { code: "521.01", name: "vat_output", debit: 50, credit: 0 },
    { code: "241.01", name: "vat_input", debit: 0, credit: 50 },
  ]);
  assert.deepEqual(vatSettlementLines("pay_budget", 100.005, CODES), [
    { code: "521.01", name: "vat_output", debit: 100.01, credit: 0 },
    { code: "223.04", name: "vat_deposit", debit: 0, credit: 100.01 },
  ]);
  for (const kind of VAT_SETTLEMENT_KINDS) {
    const lines = vatSettlementLines(kind, 12.34, CODES);
    const dr = lines.reduce((s, l) => s + l.debit, 0);
    const cr = lines.reduce((s, l) => s + l.credit, 0);
    assert.equal(Math.round(dr * 100), Math.round(cr * 100));
  }
  assert.deepEqual(vatSettlementLines("offset", 0, CODES), []);
  assert.equal(vatSettlementLines("pay_budget", 5, { ...CODES, deposit: null })[1].code, "—");
});

test("limits and defaults: offset = min(payable, receivable); pay = min(payable, deposit balance); never negative", () => {
  assert.equal(vatSettlementLimit("offset", JAN), 50);
  assert.equal(vatSettlementLimit("offset", { openPayable: 30, openReceivable: 100 }), 30);
  assert.equal(vatSettlementLimit("offset", { openPayable: -5, openReceivable: 100 }), 0);
  assert.equal(vatSettlementLimit("offset", { openPayable: 10, openReceivable: -1 }), 0);
  assert.equal(vatSettlementLimit("pay_budget", { openPayable: 130, openReceivable: 0 }, 100), 100);
  assert.equal(vatSettlementLimit("pay_budget", { openPayable: 30, openReceivable: 0 }, 100), 30);
  assert.equal(vatSettlementLimit("pay_budget", { openPayable: 30, openReceivable: 0 }, null), 30);
  assert.equal(vatSettlementLimit("pay_budget", { openPayable: 30, openReceivable: 0 }, -10), 0);
  assert.equal(vatSettlementDefault("offset", JAN), 50);
});

test("validation: the same refusals as the database", () => {
  const ctx = { month: JAN, depositBalance: 100, today: "2025-03-01" };
  const ok = { kind: "offset", month: "2025-01-01", accountId: null, amount: "50", date: "2025-02-20" };
  assert.deepEqual(validateVatSettlementForm(ok, ctx), {});
  assert.equal(validateVatSettlementForm({ ...ok, amount: "" }, ctx).amount, "vatSettlement.errors.vat_amount_required");
  assert.equal(validateVatSettlementForm({ ...ok, amount: "abc" }, ctx).amount, "vatSettlement.errors.vat_amount_required");
  assert.equal(validateVatSettlementForm({ ...ok, amount: "60" }, ctx).amount, "vatSettlement.errors.vat_above_receivable");
  assert.equal(validateVatSettlementForm({ ...ok, amount: "181" }, ctx).amount, "vatSettlement.errors.vat_above_payable");
  assert.equal(validateVatSettlementForm({ ...ok, date: "2025-03-02" }, ctx).date, "vatSettlement.errors.vat_future_date");
  assert.equal(validateVatSettlementForm({ ...ok, date: "2024-12-31" }, ctx).date, "vatSettlement.errors.vat_date_before_period");
  assert.equal(validateVatSettlementForm({ ...ok, date: "" }, ctx).date, "vatSettlement.errors.vat_date_required");
  const pay = { ...ok, kind: "pay_budget", accountId: "a", amount: "100" };
  assert.deepEqual(validateVatSettlementForm(pay, ctx), {});
  assert.equal(validateVatSettlementForm({ ...pay, accountId: null }, ctx).account, "vatSettlement.errors.vat_account_required");
  assert.equal(validateVatSettlementForm({ ...pay, amount: "120" }, ctx).amount, "vatSettlement.errors.vat_deposit_insufficient");
  assert.equal(validateVatSettlementForm({ ...pay, amount: "1 50,5" }, { ...ctx, depositBalance: 1000 }).amount, undefined);
});

test("money and months", () => {
  assert.equal(parseVatMoney(" 1 234,567 "), 1234.57);
  assert.equal(parseVatMoney(""), null);
  assert.ok(Number.isNaN(parseVatMoney("x")));
  assert.equal(vatPeriodMonth("2025-01-17"), "2025-01-01");
  assert.equal(vatPeriodMonth("2025-13-01"), null);
  assert.equal(vatPeriodMonth("Jan"), null);
  const rows = [
    { month: "2025-01-01", outputVat: 180, inputVat: 50, offsets: 50, paidToBudget: 100, openPayable: 30, openReceivable: 0 },
    { month: "2025-02-01", outputVat: 30, inputVat: 100, offsets: 30, paidToBudget: 0, openPayable: 0, openReceivable: 70 },
  ];
  assert.deepEqual(sortVatMonths(rows).map((r) => r.month), ["2025-02-01", "2025-01-01"]);
  assert.deepEqual(vatMonthTotals(rows), { outputVat: 210, inputVat: 150, offsets: 80, paidToBudget: 100, openPayable: 30, openReceivable: 70 });
});

test("error codes: every refusal of the migration maps to a translated key", () => {
  const sql = read("supabase/migrations/20261216100000_vat_settlement.sql");
  const raised = new Set([...sql.matchAll(/MESSAGE = (?:format\(\s*)?'(vat_[a-z_]+):/g)].map((m) => m[1]));
  assert.ok(raised.size >= 15);
  for (const code of raised) assert.ok(VAT_ERROR_CODES.includes(code), `${code} not in VAT_ERROR_CODES`);
  assert.equal(vatErrorKey("ERROR: vat_above_payable: Bu dövr üçün ..."), "vatSettlement.errors.vat_above_payable");
  assert.equal(vatErrorKey("vat_gl_disabled: off"), "vatSettlement.errors.vat_gl_disabled");
  assert.equal(vatErrorKey("vat_unknown_code: x"), null);
  assert.equal(vatErrorKey("forbidden: can_manage_finance"), null);
});

test("flag and route: VAT_GL off -> 404, can_manage_finance route rule, not a classic module menu item", () => {
  assert.equal(isVatGlEnabled({}), false);
  assert.equal(isVatGlEnabled({ VAT_GL: "true" }), true);
  const page = read("src/app/finance/vat/page.tsx");
  assert.match(page, /if \(!isVatGlEnabled\(\)\) notFound\(\)/);
  const manifest = read("src/modules/accounting/manifest.ts");
  const vat = manifest.indexOf('{ prefix: "/finance/vat", permission: "can_manage_finance" }');
  const finance = manifest.indexOf('{ prefix: "/finance", permission: "can_view_finance" }');
  assert.ok(vat > 0 && vat < finance, "the /finance/vat rule must come before /finance (first match wins)");
  assert.doesNotMatch(manifest, /path: "\/finance\/vat"/);
  const actions = read("src/modules/accounting/actions/vatSettlement.ts");
  assert.match(actions, /isVatGlEnabled\(\)/);
  assert.match(actions, /requirePermissionAction\("can_manage_finance"/);
  assert.doesNotMatch(actions, /createSupabaseAdminClient/);
});

test("Finance menu link: only while VAT_GL is on, only for can_manage_finance (the page's own guard)", () => {
  const item = SHELL_EXTRA_ITEMS.find((e) => e.path === "/finance/vat");
  assert.ok(item, "the /finance/vat link is a Finance extra item");
  assert.equal(item.section, "finance");
  assert.equal(item.module, "accounting");
  assert.equal(item.flag, "vatGl");
  assert.equal(item.titleKey, "nav.items.vatSettlement");
  const has = (flags) => extraItemsFor(SHELL_EXTRA_ITEMS, { newCrm: false, ...flags }).some((e) => e.path === "/finance/vat");
  assert.equal(has({}), false);
  assert.equal(has({ vatGl: false }), false);
  assert.equal(has({ vatGl: true }), true);

  // Same rule as the page: /finance/vat needs can_manage_finance, not the /finance can_view_finance.
  assert.equal(getRequiredPermission("/finance/vat"), "can_manage_finance");
  const finance = [{ id: "finance", titleKey: "f", items: [{ path: "/finance", titleKey: "nav.items.finance", module: "accounting" }] }];
  const sections = withExtraItems(finance, extraItemsFor(SHELL_EXTRA_ITEMS, { newCrm: false, vatGl: true }), (e) => ({ path: e.path, titleKey: e.titleKey, module: e.module }));
  const paths = (perms, over = {}) =>
    visibleSections(sections, { isEnabled: () => true, isAdmin: false, permissionFor: getRequiredPermission, can: (p) => perms.includes(p), ...over })
      .flatMap((s) => s.items.map((i) => i.path));
  assert.deepEqual(paths(["can_view_finance"]), ["/finance"], "view-only users do not see the link");
  assert.deepEqual(paths(["can_view_finance", "can_manage_finance"]), ["/finance", "/finance/vat"]);
  assert.deepEqual(paths([], { isAdmin: true }), ["/finance", "/finance/vat"]);
  assert.deepEqual(paths(["can_manage_finance"], { isEnabled: (m) => m !== "accounting" }), [], "accounting module off");

  // The flag comes from the server env through the layout, like OWNER_FUNDS.
  const layout = read("src/app/layout.tsx");
  assert.match(layout, /<VatGlProvider enabled=\{isVatGlEnabled\(\)\}>/);
  const shell = read("src/components/shell/useShell.ts");
  assert.match(shell, /const vatGl = useVatGlFlag\(\);/);
  assert.match(shell, /"\/finance\/vat": Percent/);
  assert.match(read("src/lib/shell/appMenu.ts"), /"\/finance\/opening-balances", "\/finance\/vat"/);
  assert.equal(crumbLabel("/finance/vat", "vat", (key) => key), "nav.items.vatSettlement");
});

test("menu label in az / en / ru", () => {
  assert.equal(azMessages.nav.items.vatSettlement, "ƏDV hesablaşması");
  assert.equal(enMessages.nav.items.vatSettlement, "VAT settlement");
  assert.equal(ruMessages.nav.items.vatSettlement, "Расчёты по НДС");
  for (const m of [azMessages, enMessages, ruMessages]) assert.equal(m.nav.items.vatSettlement, m.vatSettlement.title);
});

test("migration: guards, idempotency, audit, grants", () => {
  const sql = read("supabase/migrations/20261216100000_vat_settlement.sql");
  for (const fn of ["vat_month_summary(DATE, DATE)", "vat_settlement_preview(DATE)", "vat_settlement_post(JSONB)", "vat_settlement_cancel(UUID, TEXT)"]) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn.replace(/[()]/g, "\\$&")} FROM PUBLIC, anon;`));
  }
  assert.match(sql, /_require_any_permission\(ARRAY\['can_manage_finance'\]\)/);
  assert.match(sql, /IF NOT public\.vat_gl_enabled\(\) THEN/);
  assert.match(sql, /PERFORM public\.use_document_date\(v_date\)/);
  assert.match(sql, /WHERE idempotency_key = v_key/);
  assert.equal((sql.match(/INSERT INTO public\.audit_logs/g) ?? []).length, 2);
  assert.match(sql, /reverse_journal_entry\(v_s\.journal_entry_id/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.doesNotMatch(sql, /'refund'/);
  const ci = read(".github/workflows/db-baseline.yml");
  assert.match(ci, /supabase\/tests\/vat_settlement\.sql/);
});

test("texts: every vatSettlement key in az, en and ru, every error code translated", () => {
  const keys = (o, p = "") => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
  const az = keys(azMessages.vatSettlement).sort();
  assert.deepEqual(keys(enMessages.vatSettlement).sort(), az);
  assert.deepEqual(keys(ruMessages.vatSettlement).sort(), az);
  for (const code of VAT_ERROR_CODES) assert.ok(az.includes(`errors.${code}`), `missing errors.${code}`);
  const page = read("src/modules/accounting/components/vatSettlement/VatSettlementPage.tsx");
  for (const m of page.matchAll(/g\("([a-zA-Z_.]+)"/g)) assert.ok(az.includes(m[1]), `missing text ${m[1]}`);
});
