import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchProfileDisplayNames } from "../src/lib/profiles/displayNames.ts";
import { azMessages } from "../src/i18n/messages/az.ts";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

function fakeClient(rpcRows, profileRows) {
  const calls = { rpc: 0, profiles: 0 };
  return {
    calls,
    rpc: async () => {
      calls.rpc += 1;
      return { data: rpcRows, error: null };
    },
    from: () => ({
      select: () => ({
        in: async () => {
          calls.profiles += 1;
          return { data: profileRows, error: null };
        },
      }),
    }),
  };
}

test("LOT-POP-1: the lot split popover is portalled into the design scope", () => {
  const src = read("src/modules/inventory/components/LotPicker.tsx");
  assert.match(src, /const \{ portalContainer \} = useDesignScope\(\);/);
  assert.match(src, /<Popover\.Portal container=\{portalContainer \?\? undefined\}>/);
  assert.doesNotMatch(src, /<Popover\.Portal>/);
});

test("user names: with the service role (no rows from the function) profiles are read directly", async () => {
  const client = fakeClient([], [{ id: ID_A, full_name: " Aynur " }]);
  const names = await fetchProfileDisplayNames(client, [ID_A]);
  assert.equal(names.get(ID_A), "Aynur");
  assert.equal(client.calls.profiles, 1);
});

test("user names: a signed-in answer is used as it is, without a second read", async () => {
  const client = fakeClient([{ id: ID_A, full_name: "Aynur" }, { id: ID_B, full_name: null }], []);
  const names = await fetchProfileDisplayNames(client, [ID_A, ID_B]);
  assert.equal(names.get(ID_A), "Aynur");
  assert.equal(names.has(ID_B), false);
  assert.equal(client.calls.profiles, 0);
});

test("NAV-2: transfer documents name their crumb with the document number", () => {
  assert.match(read("src/modules/inventory/components/stockTransfers/StockTransferDocPage.tsx"), /useRecordCrumb\(q\.data\?\.transfer\.referenceNumber\)/);
  assert.match(read("src/modules/accounting/components/cashTransfers/CashTransferDetailPage.tsx"), /useRecordCrumb\(q\.data\?\.transfer\.transferNo\)/);
  const bar = read("src/components/layout/AppTopBar.tsx");
  assert.match(bar, /useRecordLabel\(pathname\)/);
});

test("OVL: cancel dialogs say Close for closing and name the destructive action", () => {
  for (const f of [
    "src/modules/inventory/components/stockTransfers/StockTransferDocPage.tsx",
    "src/modules/accounting/components/cashTransfers/CashTransferDetailPage.tsx",
    "src/modules/accounting/components/ownerFunds/OwnerFundsPage.tsx",
  ]) {
    const src = read(f);
    assert.match(src, /setAsking\(false\)\} disabled=\{busy\}>\s*\{t\("common\.close"\)\}\s*<\/Button>\s*<Button variant="danger"/, f);
  }
  for (const section of ["stockTransfers", "cashTransfers", "ownerFunds"]) {
    assert.notEqual(azMessages[section].cancel, azMessages.common.cancel, section);
    assert.notEqual(azMessages[section].cancel, azMessages.common.close, section);
  }
});
