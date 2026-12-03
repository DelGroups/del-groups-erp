// COA-4: the chart of accounts settings page. The tree builder (levels, roll-up balances, flatten with
// the open set, search and inactive filter), the validators (names, role and remap targets, deactivate
// blockers, error keys, next code), the flag, the wiring (settings item, route permission, provider,
// 404 page, actions), the migration's promises and the texts in az / en / ru. The database behaviour is
// checked by supabase/tests/coa_settings.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COA_ERROR_CODES,
  allCoaParentIds,
  buildCoaTree,
  canAddSubaccount,
  coaErrorKey,
  coaKind,
  coaName,
  deactivateBlocker,
  flattenCoaTree,
  isEditableSubaccount,
  nextSubaccountCode,
  remapTargetOptions,
  roleTargetOptions,
  validateCoaNames,
} from "../src/lib/accounting/coaTree.ts";
import { isCoaSettingsEnabled } from "../src/lib/features/coaSettings.ts";
import { SETTINGS_ITEMS, visibleSettingsItems } from "../src/lib/settings/items.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const lookup = (messages, key) => key.split(".").reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), messages);

let n = 0;
const row = (code, extra = {}) => ({
  id: extra.id ?? `id-${code}`,
  code,
  name: extra.name ?? `Name ${code}`,
  name_i18n: extra.name_i18n ?? null,
  account_type: extra.account_type ?? "asset",
  normal_side: extra.normal_side ?? "debit",
  statement: "balance",
  legacy_code: extra.legacy_code ?? null,
  parent_id: extra.parent_id ?? null,
  is_group: extra.is_group ?? !/\./.test(code),
  is_active: extra.is_active ?? true,
  is_system: extra.is_system ?? true,
  debit: extra.debit ?? 0,
  credit: extra.credit ?? 0,
  line_count: extra.line_count ?? 0,
  roles: extra.roles ?? [],
  cash_accounts: extra.cash_accounts ?? [],
  _n: n++,
});

// A small national chart: section 2, group 22, account 221 with two sub-accounts, account 211 with one,
// and an old 4-digit inactive code with no parent.
const CHART = [
  row("2"),
  row("22", { parent_id: "id-2" }),
  row("221", { parent_id: "id-22" }),
  row("221.01", { parent_id: "id-221", debit: 100, credit: 30, line_count: 3, roles: ["cash"], name_i18n: { az: "Kassa", en: "Cash desk", ru: "Касса" } }),
  row("221.02", { parent_id: "id-221", debit: 10, credit: 10, line_count: 2 }),
  row("21", { parent_id: "id-2" }),
  row("211", { parent_id: "id-21" }),
  row("211.01", { parent_id: "id-211", debit: 50, line_count: 1, is_active: false, legacy_code: "2110" }),
  row("2110", { is_group: false, is_active: false }),
];

test("kinds follow the national chart's levels", () => {
  assert.equal(coaKind("2", true), "section");
  assert.equal(coaKind("22", true), "group");
  assert.equal(coaKind("221", true), "account");
  assert.equal(coaKind("221.01", false), "subaccount");
  assert.equal(coaKind("221.01", true), "other", "a group with a sub-account code is not editable");
  assert.equal(coaKind("2110", false), "other");
  assert.ok(isEditableSubaccount({ code: "221.01", is_group: false }));
  for (const code of ["2", "22", "221", "2110", "021.01"]) assert.ok(!isEditableSubaccount({ code, is_group: code.length < 4 }), code);
  assert.ok(canAddSubaccount({ code: "221", is_group: true, is_active: true }));
  assert.ok(!canAddSubaccount({ code: "221", is_group: true, is_active: false }));
  assert.ok(!canAddSubaccount({ code: "22", is_group: true, is_active: true }));
  assert.ok(!canAddSubaccount({ code: "221.01", is_group: false, is_active: true }));
});

test("the tree is built by parent, sorted by code, with balances and line counts rolled up", () => {
  const roots = buildCoaTree(CHART);
  assert.deepEqual(roots.map((r) => r.row.code), ["2", "2110"], "rows without a parent are roots");
  const [two] = roots;
  assert.deepEqual(two.children.map((c) => c.row.code), ["21", "22"]);
  const g22 = two.children[1];
  const a221 = g22.children[0];
  assert.deepEqual(a221.children.map((c) => c.row.code), ["221.01", "221.02"]);
  assert.equal(a221.children[0].depth, 3);
  assert.equal(a221.balance, 70);
  assert.equal(a221.lineCount, 5);
  assert.equal(two.balance, 120, "70 + 50 (inactive rows still count)");
  assert.equal(two.lineCount, 6);
  // A parent cycle does not loop forever.
  const cyc = buildCoaTree([row("9", { id: "a", parent_id: "b" }), row("91", { id: "b", parent_id: "a" })]);
  assert.equal(cyc.length, 0, "a pure cycle has no root");
});

test("flatten: only open nodes show their children; inactive rows hidden unless asked", () => {
  const roots = buildCoaTree(CHART);
  const codes = (opts) => flattenCoaTree(roots, { locale: "az", expanded: new Set(), ...opts }).map((r) => r.node.row.code);
  assert.deepEqual(codes({}), ["2"]);
  assert.deepEqual(codes({ expanded: new Set(["id-2", "id-22", "id-221"]) }), ["2", "21", "22", "221", "221.01", "221.02"]);
  assert.deepEqual(codes({ expanded: new Set(["id-2", "id-21", "id-211"]), showInactive: true }), ["2", "21", "211", "211.01", "22", "2110"]);
  const flat = flattenCoaTree(roots, { locale: "az", expanded: new Set(["id-2"]) });
  assert.deepEqual(flat.map((r) => [r.node.row.code, r.hasChildren, r.expanded]), [["2", true, true], ["21", true, false], ["22", true, false]]);
  const all = allCoaParentIds(roots);
  assert.ok(all.has("id-221") && all.has("id-2") && !all.has("id-221.01"));
});

test("search shows every match with its ancestors, in any language, by code or old code", () => {
  const roots = buildCoaTree(CHART);
  const codes = (search, showInactive = false) => flattenCoaTree(roots, { locale: "ru", expanded: new Set(), search, showInactive }).map((r) => r.node.row.code);
  assert.deepEqual(codes("касса"), ["2", "22", "221", "221.01"]);
  assert.deepEqual(codes("CASH DESK"), ["2", "22", "221", "221.01"]);
  assert.deepEqual(codes("221.02"), ["2", "22", "221", "221.02"]);
  assert.deepEqual(codes("2110"), [], "inactive matches stay hidden");
  assert.deepEqual(codes("2110", true), ["2", "21", "211", "211.01", "2110"]);
  assert.deepEqual(codes("nothing like this"), []);
});

test("names: the user's language, then az, then the stored name", () => {
  const r = CHART[3];
  assert.equal(coaName(r, "en"), "Cash desk");
  assert.equal(coaName(r, "ru"), "Касса");
  assert.equal(coaName({ name: "X", name_i18n: { az: "Kassa", en: " " } }, "en"), "Kassa");
  assert.equal(coaName({ name: "X", name_i18n: null }, "ru"), "X");
});

test("name validation: az required, at most 200, en/ru fall back to az", () => {
  assert.deepEqual(validateCoaNames({ az: " " }), { ok: false, field: "az", error: "required" });
  assert.deepEqual(validateCoaNames({ az: "Bank", en: "x".repeat(201) }), { ok: false, field: "en", error: "tooLong" });
  assert.deepEqual(validateCoaNames({ az: " Bank AZN ", ru: "Банк" }), { ok: true, names: { az: "Bank AZN", en: "Bank AZN", ru: "Банк" } });
  assert.equal(validateCoaNames({ az: "a".repeat(200) }).ok, true);
});

test("role targets: active sub-accounts of the same type and side, not the current one", () => {
  const rows = [
    row("221.01"),
    row("221.02"),
    row("221.03", { is_active: false }),
    row("531.01", { account_type: "liability", normal_side: "credit" }),
    row("221", { is_group: true }),
    row("223.01", { normal_side: "credit" }),
  ];
  assert.deepEqual(roleTargetOptions(rows, rows[0]).map((r) => r.code), ["221.02"]);
  assert.deepEqual(roleTargetOptions(rows, null).map((r) => r.code), ["221.01", "221.02", "223.01", "531.01"]);
  assert.deepEqual(remapTargetOptions(rows, rows[0].id).map((r) => r.code), ["221.02", "223.01", "531.01"]);
});

test("deactivate blockers mirror the database: balance, role, cash account", () => {
  const roots = buildCoaTree(CHART);
  const a221 = roots[0].children[1].children[0];
  assert.equal(deactivateBlocker(a221.children[0]), "hasBalance");
  assert.equal(deactivateBlocker(a221.children[1]), null, "10 - 10 = 0, no role");
  assert.equal(deactivateBlocker({ row: row("221.05", { roles: ["cash"] }), balance: 0 }), "hasRole");
  assert.equal(deactivateBlocker({ row: row("221.05", { cash_accounts: ["Kassa"] }), balance: 0.004 }), "hasCashAccount");
});

test("RPC refusals map to texts; every code the migration raises has one in az/en/ru", () => {
  assert.equal(coaErrorKey("coa_has_role: 221.01 hesabı rollarda"), "coaSettings.errors.coa_has_role");
  assert.equal(coaErrorKey("permission denied"), null);
  const sql = read("supabase/migrations/20261214100000_coa_settings.sql");
  const raised = [...new Set([...sql.matchAll(/'(coa_[a-z_]+):/g)].map((m) => m[1]))].sort();
  assert.deepEqual([...COA_ERROR_CODES].sort(), raised);
  for (const m of [azMessages, enMessages, ruMessages]) for (const code of COA_ERROR_CODES) assert.equal(typeof m.coaSettings.errors[code], "string", code);
});

test("next sub-account code: one past the highest in the chart and the map", () => {
  assert.equal(nextSubaccountCode("221", ["221", "221.01", "221.02", "2210"]), "221.03");
  assert.equal(nextSubaccountCode("221", ["221.09", "221.10"]), "221.11");
  assert.equal(nextSubaccountCode("611", []), "611.01");
});

test("COA_SETTINGS is off unless set to true", () => {
  assert.equal(isCoaSettingsEnabled({}), false);
  assert.equal(isCoaSettingsEnabled({ COA_SETTINGS: "1" }), false);
  assert.equal(isCoaSettingsEnabled({ COA_SETTINGS: " TRUE " }), true);
});

test("wiring: settings item behind its flag and can_manage_finance, route permission, 404, provider", () => {
  const item = SETTINGS_ITEMS.find((i) => i.id === "chart-of-accounts");
  assert.ok(item);
  assert.equal(item.path, "/settings/chart-of-accounts");
  assert.equal(item.permission, "can_manage_finance");
  assert.equal(item.flag, "coaSettings");
  const base = { can: () => true, isAdmin: false, isEnabled: () => true, newUi: true, flags: { coaSettings: true } };
  const ids = (a) => visibleSettingsItems(a).map((i) => i.id);
  assert.ok(ids(base).includes("chart-of-accounts"));
  assert.ok(!ids({ ...base, flags: { coaSettings: false } }).includes("chart-of-accounts"));
  assert.ok(!ids({ ...base, can: (p) => p !== "can_manage_finance" }).includes("chart-of-accounts"));
  assert.ok(!ids({ ...base, isEnabled: (m) => m !== "accounting" }).includes("chart-of-accounts"));

  assert.match(read("src/modules/accounting/manifest.ts"), /\{ prefix: "\/settings\/chart-of-accounts", permission: "can_manage_finance" \}/);
  const page = read("src/app/settings/chart-of-accounts/page.tsx");
  assert.match(page, /if \(!isCoaSettingsEnabled\(\)\) notFound\(\);/);
  assert.match(read("src/app/layout.tsx"), /<CoaSettingsProvider enabled=\{isCoaSettingsEnabled\(\)\}>/);
  assert.match(read("src/components/settings/useSettingsItems.ts"), /useCoaSettingsFlag\(\)/);
  const actions = read("src/modules/accounting/actions/coaSettings.ts");
  assert.match(actions, /isCoaSettingsEnabled\(\)/);
  assert.match(actions, /requirePermissionAction\("can_manage_finance"/);
  for (const rpc of ["coa_settings_chart", "coa_add_subaccount", "coa_rename_subaccount", "coa_set_subaccount_active", "coa_set_role_account", "coa_remap_account"]) {
    assert.match(actions, new RegExp(`rpc\\("${rpc}"`), rpc);
  }
  assert.doesNotMatch(actions, /createSupabaseAdminClient/, "the user's own session, never the service role");
  const ui = read("src/modules/accounting/components/coaSettings/CoaSettingsPage.tsx");
  assert.match(ui, /<SettingsTabs activeTab="chart-of-accounts" \/>/);
  assert.match(ui, /if \(settingsV2\)/);
  assert.match(ui, /<StandardGrid/);
  assert.doesNotMatch(ui, /#[0-9a-fA-F]{3,6}\b/, "tokens only, no raw colours");
});

test("migration: definer RPCs check the permission, write an audit row, and are closed to anon", () => {
  const sql = read("supabase/migrations/20261214100000_coa_settings.sql");
  for (const fn of ["coa_add_subaccount", "coa_rename_subaccount", "coa_set_subaccount_active", "coa_set_role_account"]) {
    const body = sql.slice(sql.indexOf(`FUNCTION public.${fn}(`));
    const end = body.indexOf("$$;");
    const def = body.slice(0, end);
    assert.match(def, /SECURITY DEFINER/, fn);
    assert.match(def, /PERFORM public\._coa_settings_check\(\)/, fn);
    assert.match(def, /INSERT INTO public\.audit_logs/, fn);
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC, anon`), fn);
  }
  assert.match(sql, /user_is_admin\(\)/);
  assert.match(sql, /can_manage_finance/);
  assert.match(sql, /coa_role_type/);
  assert.match(sql, /_coa_next_subaccount_code/);
});

test("texts exist in az, en and ru with the same keys", () => {
  const keys = (node, prefix = "") => Object.entries(node).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
  const az = keys(azMessages.coaSettings).sort();
  assert.deepEqual(keys(enMessages.coaSettings).sort(), az);
  assert.deepEqual(keys(ruMessages.coaSettings).sort(), az);
  for (const m of [azMessages, enMessages, ruMessages]) {
    assert.equal(typeof lookup(m, "settingsNav.coaSettings.title"), "string");
    assert.equal(typeof lookup(m, "settingsNav.coaSettings.description"), "string");
  }
  // Every key the page uses exists.
  const ui = read("src/modules/accounting/components/coaSettings/CoaSettingsPage.tsx");
  for (const [, key] of ui.matchAll(/\bc\("([a-zA-Z.]+)"/g)) assert.equal(typeof lookup(azMessages.coaSettings, key), "string", key);
});
