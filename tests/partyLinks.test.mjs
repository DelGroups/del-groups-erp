// PARTY_SCREEN on: global search, the duplicate lists and the debtors report open the new counterparty card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { partnerCardHref } from "../src/lib/partners/partnerCardHref.ts";
import { globalSearchHref } from "../src/lib/search/globalSearch.ts";
import { duplicateCandidateHref } from "../src/lib/duplicates/duplicateCandidates.ts";
import { partyHref } from "../src/lib/partners/partyReport.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const row = { partnerId: "p1", customerId: "c1", supplierId: null, consigneeIds: [] };

test("off: partners open the old page", () => {
  for (const href of [partnerCardHref("p1", false), globalSearchHref({ kind: "partner", id: "p1" }), duplicateCandidateHref("partner", "p1"), partyHref(row)])
    assert.equal(href, "/dashboard/partners/p1");
});

test("on: partners open the new card, everything else stays", () => {
  for (const href of [partnerCardHref("p1", true), globalSearchHref({ kind: "partner", id: "p1" }, true), duplicateCandidateHref("partner", "p1", true), partyHref(row, true)])
    assert.equal(href, "/partners/p1");
  assert.equal(partnerCardHref("a/b", true), "/partners/a%2Fb");
  assert.equal(globalSearchHref({ kind: "sale", id: "s" }, true), "/sales/s");
  assert.equal(duplicateCandidateHref("product", "x", true), "/products?highlight=x");
  assert.equal(duplicateCandidateHref("customer", "c", true), "/customers?record=c");
  assert.equal(partyHref({ ...row, partnerId: null }, true), "/customers");
});

test("the screens pass the flag on", () => {
  for (const [file, call] of [
    ["src/components/search/GlobalSearch.tsx", "globalSearchHref(hit, partyScreen)"],
    ["src/components/duplicates/DuplicateWarning.tsx", "duplicateCandidateHref(entity, candidate.id, partyScreen)"],
    ["src/app/settings/party-report/page.client.tsx", "partyHref(row, partyScreen)"],
    ["src/modules/accounting/components/debtorReports/DebtorCreditorPage.tsx", "partnerCardHref(partnerId, partyScreen)"],
  ]) {
    const src = read(file);
    assert.ok(src.includes(call), file);
    assert.ok(src.includes("const partyScreen = usePartyScreen();"), file);
    assert.ok(!src.includes("/dashboard/partners"), file);
  }
});

test("search shows a partner only to someone the new card opens for", () => {
  // /partners has no route permission, so without this check every user would see the hits.
  const src = read("src/components/search/GlobalSearch.tsx").replace(/\r\n/g, "\n");
  assert.match(src, /hit\.kind === "partner" && partyScreen\) \{\n\s+return canSeeParties\(/);
});
