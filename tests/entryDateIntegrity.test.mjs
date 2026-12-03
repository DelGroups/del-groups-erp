// FIX-2: Baku "today" for journals and documents, RPC errors that reach the app, the broken 'Ə', the amend flag and
// the official sale fields saved with the draft. The database behaviour is checked by
// supabase/tests/entry_date_integrity.sql; these check the app side and the migration's promises.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatRpcError, splitRpcErrorCode } from "../src/lib/forms/rpcErrors.ts";
import { saleOfficialHeaderFields } from "../src/lib/finance/officialTransaction.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const MIGRATION = "supabase/migrations/20261217100000_entry_date_integrity.sql";
const t = (key) => ({ "rpcErrors.overpayment": "Ödəniş qalan borcdan çoxdur", "rpcErrors.forbidden": "İcazə yoxdur", "common.error": "Xəta" })[key] ?? key;

test("errors: 'code: text' from the database keeps the code for mapping and shows the text", () => {
  assert.deepEqual(splitRpcErrorCode("partner_not_found: Tərəfdaş tapılmadı"), { code: "partner_not_found", text: "Tərəfdaş tapılmadı" });
  assert.deepEqual(splitRpcErrorCode("Tərəfdaş tapılmadı"), { code: null, text: "Tərəfdaş tapılmadı" });
  assert.deepEqual(splitRpcErrorCode("gl_role_missing:vat_output"), { code: null, text: "gl_role_missing:vat_output" });
  // Mapped by code, as before.
  assert.equal(formatRpcError("overpayment: Ödəniş məbləği qalıqdan çoxdur", t), "Ödəniş qalan borcdan çoxdur");
  assert.equal(formatRpcError("forbidden: Satış ləğvi üçün icazəniz yoxdur", t), "İcazə yoxdur");
  // Not mapped: the Azerbaijani text without the code.
  assert.equal(formatRpcError("partner_not_found: Tərəfdaş tapılmadı", t), "Tərəfdaş tapılmadı");
  assert.equal(formatRpcError("order_required: Təhvil üçün sifariş seçin", t), "Təhvil üçün sifariş seçin");
  // Old forms unchanged.
  assert.equal(formatRpcError("Hesab tapılmadı", t), "Hesab tapılmadı");
  assert.equal(formatRpcError("", t), "Xəta");
});

test("official sale fields: sent with the draft, vat_total and total_amount follow them", () => {
  const header = saleOfficialHeaderFields({
    is_official: true, contract_id: "c1", vat_mode: "exclusive", subtotal_amount: 100, vat_rate: 18, vat_amount: 18, grand_total: 118,
  });
  assert.deepEqual(header, {
    is_official: true, contract_id: "c1", vat_mode: "exclusive", subtotal_amount: 100, vat_rate: 18, vat_amount: 18, grand_total: 118,
    vat_total: 18, total_amount: 118,
  });
  const src = read("src/modules/sales/lib/submitSale.ts");
  assert.match(src, /\.\.\.\(payload\.officialFields \? saleOfficialHeaderFields\(payload\.officialFields\) : \{\}\)/);
  // After posting, only the legacy immediate path (process_sales_invoice_event) writes them.
  assert.match(src, /if \(payload\.officialFields && !officialSavedWithDraft\)/);
  // Exactly one call passes officialSavedWithDraft = false: the immediate path, after process_sales_invoice_event.
  assert.equal((src.match(/validItems, true, false\)/g) ?? []).length, 1);
  const immediate = src.indexOf('supabase.rpc("process_sales_invoice_event"');
  assert.ok(immediate > 0 && src.indexOf("validItems, true, false)") > immediate);
});

test("migration: Baku today, no broken RAISE, no broken 'Ə', amend never NULL, official fields in the draft", () => {
  const sql = read(MIGRATION);
  // 1. today
  const body = (fn) => {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
    assert.ok(start >= 0, fn);
    const open = sql.indexOf("$function$", start);
    return sql.slice(start, sql.indexOf("$function$", open + 1));
  };
  for (const fn of [
    "create_journal_entry", "guard_journal_entry_period", "reverse_journal_entry", "process_sales_invoice_event",
    "save_sales_invoice_draft", "save_purchase_invoice_draft", "process_production_delivery_event", "post_inventory_writeoff",
    "record_expense_atomic", "reimburse_expense_atomic", "create_production_expense_atomic", "create_consignment_dispatch_atomic",
    "set_consignment_initial_balance_atomic", "pay_employee_advance_atomic", "assert_expense_date_postable",
    "process_invoice_payment_event",
  ]) {
    assert.doesNotMatch(body(fn), /\bCURRENT_DATE\b/i, fn);
    assert.match(body(fn), /public\.document_today\(\)/, fn);
  }
  assert.match(sql, /\(NULLIF\(p_payload->>'date', ''\)::timestamptz AT TIME ZONE 'Asia\/Baku'\)::date/);
  assert.match(sql, /SELECT COALESCE\(je\.entry_date, \(je\.date AT TIME ZONE 'Asia\/Baku'\)::date\);/);
  assert.match(sql, /ALTER TABLE public\.journal_entries ALTER COLUMN entry_date SET DEFAULT public\.document_today\(\);/);
  assert.match(sql, /ALTER TABLE public\.sales ALTER COLUMN doc_date SET DEFAULT public\.document_today\(\);/);
  // 2. raise
  const code = sql.replace(/^--.*$/gm, "");
  for (const m of code.matchAll(/RAISE\s+EXCEPTION\s+'[^']*'([\s\S]*?);/gi)) assert.doesNotMatch(m[1], /\bMESSAGE\s*=/i, m[0]);
  assert.match(sql, /MESSAGE = 'entry_not_found: Müxabirləşmə tapılmadı'/);
  // 3. mojibake
  assert.ok(!sql.includes("Æ\u008f"), "broken 'Ə' left");
  // 4. amend
  assert.match(sql, /SELECT COALESCE\(current_setting\('app\.invoice_amend', true\) = 'on', false\);/);
  // 5. official
  assert.match(sql, /IF v_header \? 'is_official' THEN/);
});

test("migration: leaves the functions of the open PRs #174 (VAT-1) and #176 (FIX-1) alone", () => {
  const sql = read(MIGRATION);
  for (const fn of [
    "post_purchase_bill_gl_journal", "post_sale_invoice_gl_journal", "_vat_gl_sale_vat", "_vat_gl_purchase_vat",
    "_vat_gl_net_purchase_layers", "vat_gl_enabled", "vat_gl_history_gap",
    "post_purchase_invoice_draft", "process_purchase_receipt_event", "apply_document_additional_expenses",
    "_purchase_expense_totals", "_purchase_layer_unit_cost",
  ]) {
    assert.doesNotMatch(sql, new RegExp(`FUNCTION public\\.${fn}\\(`), fn);
  }
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION/g) ?? []).length, 43);
});

test("CI and the read-only history query", () => {
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/entry_date_integrity\.sql/);
  const drift = read("supabase/scripts/entry_date_drift.sql");
  assert.doesNotMatch(drift, /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/);
  assert.match(drift, /doc_date_differs/);
});
