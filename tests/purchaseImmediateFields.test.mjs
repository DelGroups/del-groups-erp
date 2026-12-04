// FIX-3: the immediate purchase path (process_purchase_receipt_event) stores the official / VAT fields in the
// posting call itself, dates "today" in Baku, and raises real errors. The database behaviour is checked by
// supabase/tests/purchase_immediate_fields.sql; these check the app side and the migration's promises.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { purchaseOfficialHeaderFields } from "../src/lib/finance/officialTransaction.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const MIGRATION = "supabase/migrations/20261218100000_purchase_immediate_fields.sql";

test("official purchase fields go in the header; total_amount stays the posted total", () => {
  const fields = { is_official: true, contract_id: "c1", vat_mode: "exclusive", subtotal_amount: 100, vat_rate: 18, vat_amount: 18, grand_total: 118 };
  assert.deepEqual(purchaseOfficialHeaderFields(fields), fields);
  assert.ok(!("total_amount" in purchaseOfficialHeaderFields(fields)));
});

test("submitPurchaseImmediate sends them with the RPC and no longer writes them after it", () => {
  const src = read("src/modules/purchases/lib/submitPurchase.ts");
  const build = src.slice(src.indexOf("function buildCreatePurchasePayload"), src.indexOf("async function applyPostedMetricReceipts"));
  assert.match(build, /\.\.\.\(payload\.officialFields \? purchaseOfficialHeaderFields\(payload\.officialFields\) : \{\}\)/);
  const immediate = src.slice(src.indexOf("export async function submitPurchaseImmediate"), src.indexOf("export async function amendPurchase"));
  assert.match(immediate, /process_purchase_receipt_event/);
  assert.doesNotMatch(immediate, /persistOfficialFields\(/);
  // The draft paths are unchanged (they still persist after their RPCs).
  assert.equal((src.match(/await persistOfficialFields\(/g) ?? []).length, 4);
});

test("migration: official fields in the INSERT, Baku today, no broken 'Ə', no broken RAISE", () => {
  const sql = read(MIGRATION);
  const body = (fn) => {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
    assert.ok(start >= 0, fn);
    const open = sql.indexOf("$function$", start);
    return sql.slice(start, sql.indexOf("$function$", open + 1));
  };
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION/g) ?? []).length, 2);
  const pr = body("process_purchase_receipt_event");
  assert.match(pr, /total_amount, paid_amount, debt_amount, status, notes,\n[\s\S]*?is_official, contract_id, vat_mode, subtotal_amount, vat_rate, vat_amount, grand_total\n  \)/);
  assert.match(pr, /COALESCE\(NULLIF\(trim\(v_header->>'vat_mode'\), ''\), 'none'\)/);
  assert.match(pr, /COALESCE\(NULLIF\(v_header->>'vat_rate', ''\)::numeric, 18\)/);
  assert.doesNotMatch(pr, /\bCURRENT_DATE\b/);
  assert.equal((pr.match(/public\.document_today\(\)/g) ?? []).length, 3);
  assert.match(pr, /'Ədəd'/);
  assert.match(pr, /MESSAGE = 'items_required: Ən azı bir məhsul tələb olunur'/);
  assert.ok(!sql.includes("Æ"), "broken 'Ə' left");
  for (const fn of ["process_purchase_receipt_event", "post_purchase_invoice_draft"]) {
    const code = body(fn).replace(/^\s*--.*$/gm, "");
    for (const m of code.matchAll(/RAISE\s+EXCEPTION\s+'[^']*'([\s\S]*?);/gi)) assert.doesNotMatch(m[1], /\bMESSAGE\s*=/i, `${fn}: ${m[0]}`);
    assert.equal((code.match(/RAISE EXCEPTION USING/g) ?? []).length, 12, fn);
  }
  assert.match(sql, /NOTIFY pgrst, 'reload schema';\s*$/);
});

test("CI runs the SQL checks; the preflight knows the migration", () => {
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/purchase_immediate_fields\.sql/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261218100000_purchase_immediate_fields/);
  const t = read("supabase/tests/purchase_immediate_fields.sql");
  assert.match(t, /^begin;$/m);
  assert.match(t, /^rollback;$/m);
});
