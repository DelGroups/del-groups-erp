// FIX-4: polywood counts and sales keep GL inventory_goods and the FIFO layers in step. The database behaviour
// is checked by supabase/tests/fix4_polywood_fifo.sql; these checks pin the migration's shape and the
// one-off data script's guards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const MIGRATION = "supabase/migrations/20261219100000_fix4_polywood_fifo.sql";
const DATA = "docs/prompts/cleanup-2026-12-03/handoff/fix4_data_correction.sql";

test("the migration prefix is unique", () => {
  const prefixes = readdirSync(new URL("../supabase/migrations/", import.meta.url)).map((f) => f.split("_")[0]);
  assert.equal(prefixes.filter((p) => p === "20261219100000").length, 1);
});

test("inventory counts: both polywood branches go through the FIFO layers", () => {
  const sql = read(MIGRATION);
  const post = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.inventory_count_post"));
  const calls = post.match(/v_value := public\._inventory_count_fifo\(v_line\.product_id, v_doc\.id, v_ref, v_line\.unit_cost, v_delta\);/g) ?? [];
  assert.equal(calls.length, 2, "the pieces branch and the backdated metres branch");
  const metric = post.slice(post.indexOf("IF v_line.is_metric THEN"), post.indexOf("ELSIF v_polywood THEN"));
  assert.match(metric, /_inventory_count_fifo/);
  assert.doesNotMatch(metric, /v_value := ROUND\(v_delta \* v_line\.unit_cost, 2\)/);
  assert.match(sql, /PERFORM public\.create_inventory_batch\(p_product_id, p_count_id, p_ref, p_unit_cost, p_delta\)/);
  assert.match(sql, /-public\._fifo_consume_for_document\(p_product_id, -p_delta, p_ref, p_count_id, p_unit_cost\)/);
});

test("sales: a cut polywood line consumes its metres and posts COGS once, on the invoice date", () => {
  const sql = read(MIGRATION);
  const mixed = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.process_mixed_dimensional_sale"));
  assert.match(mixed, /IF p_sale_item_id IS NOT NULL THEN\n {4}PERFORM public\._sale_polywood_line_cogs\(p_sale_item_id\);/);
  const cogs = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public._sale_polywood_line_cogs"), sql.indexOf("-- ─── 3."));
  assert.match(cogs, /v_sale\.status IS DISTINCT FROM 'posted'/);
  assert.match(cogs, /EXISTS \(SELECT 1 FROM public\.inventory_batch_consumptions WHERE sale_item_id = p_sale_item_id\)/);
  assert.match(cogs, /public\.inventory_count_unit_cost\(v_item\.product_id\)/, "uncovered metres at the per-metre cost");
  assert.match(cogs, /PERFORM public\.use_document_date\(v_sale\.doc_date\)/);
  assert.match(cogs, /invoice_revision_suffix\(v_sale\.amend_revision\) \|\| ':cogs:' \|\| p_sale_item_id::text/);
  assert.match(sql, /used_length/);
  // process_sale_fifo_cogs is not redefined: it keeps skipping polywood lines (costed when cut).
  assert.doesNotMatch(sql, /FUNCTION public\.process_sale_fifo_cogs/);
  for (const fn of ["_inventory_count_fifo(uuid, uuid, text, numeric, numeric)", "_sale_polywood_line_metres(uuid)", "_sale_polywood_line_cogs(uuid)"]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`), fn);
  }
});

test("the data script: preview first, guarded and idempotent blocks, a final check, no COMMIT of its own", () => {
  const sql = read(DATA);
  assert.match(sql, /NOT a migration/);
  assert.match(sql, /already has FIFO rows, nothing done/);
  assert.match(sql, /no uncosted polywood sale line left, nothing done/);
  assert.match(sql, /public\._sale_polywood_line_cogs\(r\.id\)/);
  assert.match(sql, /public\._inventory_count_fifo\(r\.product_id, v_doc\.id, 'inventory_adjustment', r\.unit_cost, r\.applied_qty\)/);
  assert.match(sql, /ROUND\(gl - fifo, 2\) AS difference/);
  assert.doesNotMatch(sql, /^COMMIT;/m);
  assert.doesNotMatch(sql, /^BEGIN;/m);
});

test("CI runs the SQL checks", () => {
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/fix4_polywood_fifo\.sql/);
});
