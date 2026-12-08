// PARTY-1: Settings > Counterparty check. The database side is checked by
// supabase/tests/party_unification_report.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PARTY_DUPLICATE_KINDS,
  PARTY_FIELDS,
  PARTY_LINK_KINDS,
  PARTY_ROLES,
  groupPartyDuplicates,
  groupPartyLinks,
  mapPartyReportRow,
  partyDetailFields,
  partyHref,
  partyReportCounts,
} from "../src/lib/partners/partyReport.ts";
import { SETTINGS_ITEMS } from "../src/lib/settings/items.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const MIGRATION = "supabase/migrations/20261229100000_party_unification_report.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const raw = (over) => ({
  section: "duplicate",
  kind: "same_name",
  group_key: "same_name:competo",
  entity_key: "p:1",
  partner_id: "1",
  customer_id: "c1",
  supplier_id: null,
  consignee_ids: [],
  roles: ["customer"],
  name: "COMPETO MMC",
  voen: "1234567890",
  phone: "+994 50 111 22 33",
  documents: "4",
  receivable: "150.5",
  payable: null,
  details: null,
  ...over,
});

test("database rows map to report rows; unknown sections and kinds are dropped", () => {
  const row = mapPartyReportRow(raw({ roles: ["customer", "consignee", "robot"], consignee_ids: ["k1"] }));
  assert.equal(row.documents, 4);
  assert.equal(row.receivable, 150.5);
  assert.equal(row.payable, null);
  assert.deepEqual(row.roles, ["customer", "consignee"]);
  assert.deepEqual(row.consigneeIds, ["k1"]);
  assert.equal(row.groupKey, "same_name:competo");
  assert.equal(mapPartyReportRow(raw({ kind: "same_email" })), null);
  assert.equal(mapPartyReportRow(raw({ section: "link", kind: "same_name" })), null);
  assert.equal(mapPartyReportRow(raw({ section: "other" })), null);
  assert.equal(mapPartyReportRow(raw({ section: "link", kind: "customer_no_partner", group_key: null })).groupKey, "customer_no_partner");
});

test("duplicate groups: VÖEN first, then name, then phone; bigger groups and busier records first", () => {
  const rows = [
    raw({ kind: "same_phone", group_key: "same_phone:501112233", entity_key: "p:9" }),
    raw({ kind: "same_phone", group_key: "same_phone:501112233", entity_key: "p:8" }),
    raw({ group_key: "same_name:umico", entity_key: "p:3", name: "UMICO" }),
    raw({ group_key: "same_name:umico", entity_key: "p:4", name: "Umico MMC" }),
    raw({ entity_key: "p:1", documents: 1 }),
    raw({ entity_key: "p:2", documents: 7 }),
    raw({ entity_key: "p:5", documents: 0 }),
    raw({ kind: "same_voen", group_key: "same_voen:1234567890", entity_key: "p:1" }),
    raw({ kind: "same_voen", group_key: "same_voen:1234567890", entity_key: "p:2" }),
    raw({ section: "link", kind: "customer_no_partner", group_key: "customer_no_partner", entity_key: "c:7" }),
  ].map(mapPartyReportRow);
  const groups = groupPartyDuplicates(rows);
  assert.deepEqual(groups.map((g) => g.key), ["same_voen:1234567890", "same_name:competo", "same_name:umico", "same_phone:501112233"]);
  assert.equal(groups[0].match, "1234567890");
  assert.deepEqual(groups[1].rows.map((r) => r.entityKey), ["p:2", "p:1", "p:5"]);
  assert.deepEqual(partyReportCounts(rows), { groups: 4, counterparties: 7, links: 1 });
  assert.deepEqual(groupPartyLinks(rows).map((g) => [g.kind, g.rows.length]), [["customer_no_partner", 1]]);
});

test("details and where a counterparty opens", () => {
  assert.deepEqual(partyDetailFields("name,phone,bogus"), ["name", "phone"]);
  assert.deepEqual(partyDetailFields(null), []);
  assert.equal(partyHref({ partnerId: "p1", customerId: "c1", supplierId: null, consigneeIds: [] }), "/dashboard/partners/p1");
  assert.equal(partyHref({ partnerId: null, customerId: "c1", supplierId: null, consigneeIds: [] }), "/customers");
  assert.equal(partyHref({ partnerId: null, customerId: null, supplierId: "s1", consigneeIds: [] }), "/suppliers");
  assert.equal(partyHref({ partnerId: null, customerId: null, supplierId: null, consigneeIds: ["k1"] }), "/consignments");
});

test("every text of the page exists in az, en and ru", () => {
  const keys = [
    "settingsNav.partyReport.title",
    "settingsNav.partyReport.description",
    ...["refresh", "readOnlyNote", "duplicatesTitle", "duplicatesHint", "noDuplicates", "linksTitle", "noLinks", "deletedPartner"].map((k) => `partyReport.${k}`),
    ...["match", "name", "roles", "voen", "phone", "documents", "receivable", "payable", "details"].map((k) => `partyReport.columns.${k}`),
    ...[...PARTY_DUPLICATE_KINDS, ...PARTY_LINK_KINDS].map((k) => `partyReport.kinds.${k}`),
    ...PARTY_LINK_KINDS.map((k) => `partyReport.hints.${k}`),
    ...PARTY_ROLES.map((k) => `partyReport.roles.${k}`),
    ...PARTY_FIELDS.map((k) => `partyReport.fields.${k}`),
  ];
  for (const messages of [azMessages, enMessages, ruMessages]) {
    for (const key of keys) assert.notEqual(translate(messages, key), key, key);
    const summary = translate(messages, "partyReport.summary", { groups: 2, counterparties: 5, links: 3 });
    assert.match(summary, /2/);
    assert.doesNotMatch(summary, /\{\w+\}/);
  }
});

test("the page is an admin-only settings page and the action checks admin before the RPC", () => {
  const item = SETTINGS_ITEMS.find((i) => i.id === "party-report");
  assert.equal(item?.path, "/settings/party-report");
  assert.equal(item?.adminOnly, true);
  assert.equal(item?.permission, "can_manage_settings");
  const action = read("src/lib/actions/partyReport.ts");
  assert.ok(action.indexOf("isAdminRole") < action.indexOf('rpc("party_unification_report")'));
  assert.doesNotMatch(action, /\.(insert|update|delete|upsert)\(/);
});

test("the migration is one read-only, self-contained file", () => {
  const sql = read(MIGRATION);
  assert.doesNotMatch(sql, /^\s*\\i/m);
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  assert.doesNotMatch(sql, /\b(INSERT INTO|UPDATE public\.|DELETE FROM|ALTER TABLE|DROP )/i);
  assert.match(sql, /STABLE\s+SECURITY DEFINER/);
  assert.match(sql, /_guard_is_admin\(\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.party_unification_report\(\) FROM PUBLIC, anon, authenticated/);
  // The consignment tables belong to a module: read only when they exist.
  assert.match(sql, /to_regclass\('public\.consignment_partners'\)/);
  assert.match(sql, /to_regclass\('public\.consignment_dispatches'\)/);
});

test("the preflight, CI and generated types know the report", () => {
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /party_unification_report\(\)/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_unification_report\.sql/);
  assert.match(read("src/types/supabase.generated.ts"), /party_unification_report: \{\n\s+Args: never/);
});
