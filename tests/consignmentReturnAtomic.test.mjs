// CONS-1: the consignment Returns screen goes through one database transaction, and
// consignment_adjust_warehouse_stock() is no longer open to signed-in users. The database side is checked by
// supabase/tests/consignment_return_atomic.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { consignmentReturnErrorKey } from "../src/modules/consignment/lib/returnErrors.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const MIGRATION = "supabase/migrations/20261228100000_consignment_return_atomic.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("database refusals map to the Returns screen's messages", () => {
  assert.deepEqual(consignmentReturnErrorKey("remaining_qty: Aren Ag: Eiffel: tərəfdaşda qalan 2.5"), {
    key: "consignments.errors.remainingQty",
    params: { name: "Aren Ag: Eiffel", remaining: "2.5" },
  });
  assert.deepEqual(consignmentReturnErrorKey("not_in_partner_stock: Lamp tərəfdaşda yoxdur"), {
    key: "consignments.errors.notInPartnerStock",
  });
  assert.equal(consignmentReturnErrorKey("items_required: Qaytarılan məhsulu seçin")?.key, "consignments.errors.selectReturnProduct");
  assert.equal(consignmentReturnErrorKey("warehouse_required: Anbar seçin")?.key, "inventory.filters.warehouse");
  assert.equal(consignmentReturnErrorKey("partner_required: Tərəfdaş seçin")?.key, "partners.selectPartner");
  assert.equal(consignmentReturnErrorKey("forbidden: İcazəniz yoxdur")?.key, "rpcErrors.forbidden");
  assert.equal(consignmentReturnErrorKey("closed period"), null);
  assert.equal(consignmentReturnErrorKey(""), null);
  assert.equal(consignmentReturnErrorKey(undefined), null);
});

test("every mapped message exists in az, en and ru", () => {
  const raws = [
    "remaining_qty: X: tərəfdaşda qalan 1",
    "not_in_partner_stock: X tərəfdaşda yoxdur",
    "items_required: x",
    "warehouse_required: x",
    "partner_required: x",
    "forbidden: x",
  ];
  for (const raw of raws) {
    const { key, params } = consignmentReturnErrorKey(raw);
    for (const messages of [azMessages, enMessages, ruMessages]) {
      const text = translate(messages, key, params);
      assert.notEqual(text, key, `${key} missing`);
      assert.doesNotMatch(text, /\{\w+\}/, `${key} left a placeholder`);
    }
  }
});

test("the Returns action calls the atomic function and moves no stock itself", () => {
  const src = read("src/modules/consignment/actions/consignment.ts");
  const start = src.indexOf("export async function createConsignmentReturnAction(");
  const body = src.slice(start, src.indexOf("\nexport async function", start + 10));
  assert.match(body, /requirePermissionAction\("can_manage_consignments"/);
  assert.match(body, /admin\.rpc\("create_consignment_return_atomic"/);
  assert.doesNotMatch(body, /adjustProductStockAtWarehouse|consignment_adjust_warehouse_stock/);
  assert.doesNotMatch(body, /\.from\("consignment_(inventory|returns)"\)/);
  assert.match(body, /mapReturn\(/);
});

test("the migration is one self-contained file", () => {
  const sql = read(MIGRATION);
  assert.doesNotMatch(sql, /^\s*\\i/m);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  // Module tables are only touched when the consignment module is installed.
  assert.match(sql, /to_regclass\('public\.consignment_returns'\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.consignment_adjust_warehouse_stock\(uuid, uuid, numeric\) FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.create_consignment_return_atomic\(jsonb\) FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /user_has_permission\('can_manage_consignments'\)/);
  // Kits come back as their components; every stocked product gets a movement.
  assert.match(sql, /merge_stock_demand\(/);
  assert.match(sql, /INSERT INTO public\.stock_movements/);
  assert.match(sql, /'consignment_return'/);
});

test("the preflight, CI and generated types know the new function", () => {
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /create_consignment_return_atomic\(jsonb\)/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/consignment_return_atomic\.sql/);
  assert.match(read("src/types/supabase.generated.ts"), /create_consignment_return_atomic: \{\n\s+Args: \{ p_payload: Json \}/);
});
