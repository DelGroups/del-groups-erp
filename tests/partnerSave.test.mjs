// Creating a partner with a customer / supplier role must leave exactly one partner.
// The stand-in database behaves like the real one where it matters: a new customer or supplier gets a
// partner of its own (trigger), one customer / supplier belongs to one partner (unique index), and
// deleting a customer / supplier empties the partner's link (foreign key).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { savePartner } from "../src/lib/partners/savePartner.ts";

const MESSAGES = { customerFailed: "c", supplierFailed: "s", partnerFailed: "p" };
const LINK = { customers: "customer_id", suppliers: "supplier_id" };

function fakeDb({ triggers = true, fail = () => null } = {}) {
  const rows = { partners: [], customers: [], suppliers: [] };
  let n = 0;
  const clash = (row) => rows.partners.some((p) => p !== row && ((row.customer_id && p.customer_id === row.customer_id) || (row.supplier_id && p.supplier_id === row.supplier_id)));
  const run = (table, op, payload, filters) => {
    const broken = fail(table, op);
    if (broken) return { data: null, error: { message: broken } };
    const hit = rows[table].filter((r) => filters.every((f) => f(r)));
    if (op === "select") return { data: hit, error: null };
    if (op === "delete") {
      rows[table] = rows[table].filter((r) => !hit.includes(r));
      if (LINK[table]) for (const p of rows.partners) if (hit.some((r) => r.id === p[LINK[table]])) p[LINK[table]] = null;
      return { data: hit, error: null };
    }
    if (op === "update") {
      if (table === "partners" && hit.some((r) => clash({ ...r, ...payload }) && rows.partners.some((p) => p !== r && ((payload.customer_id && p.customer_id === payload.customer_id) || (payload.supplier_id && p.supplier_id === payload.supplier_id)))))
        return { data: null, error: { message: "duplicate key value violates unique constraint" } };
      for (const r of hit) Object.assign(r, payload);
      return { data: hit, error: null };
    }
    const row = { ...payload[0], id: `${table}-${++n}` };
    if (table === "partners" && clash(row)) return { data: null, error: { message: "duplicate key value violates unique constraint" } };
    rows[table].push(row);
    if (triggers && LINK[table]) rows.partners.push({ id: `auto-${++n}`, name: row.full_name, customer_id: null, supplier_id: null, [LINK[table]]: row.id });
    return { data: [row], error: null };
  };
  const from = (table) => {
    let op = "select";
    let payload;
    const filters = [];
    const one = (strict) => {
      const r = run(table, op, payload, filters);
      if (r.error) return r;
      return r.data.length === 1 || !strict ? { data: r.data[0] ?? null, error: null } : { data: null, error: { message: "0 rows" } };
    };
    const q = {
      select: () => q,
      insert: (v) => ((op = "insert"), (payload = v), q),
      update: (v) => ((op = "update"), (payload = v), q),
      delete: () => ((op = "delete"), q),
      eq: (c, v) => (filters.push((r) => r[c] === v), q),
      neq: (c, v) => (filters.push((r) => r[c] !== v), q),
      single: async () => one(true),
      maybeSingle: async () => one(false),
      then: (ok, bad) => Promise.resolve(run(table, op, payload, filters)).then(ok, bad),
    };
    return q;
  };
  return { rows, client: { from } };
}

const input = (over = {}) => ({ name: " Xəzər ", is_customer: false, is_supplier: false, iban: "AZ1", ...over });
const ROLES = [{ is_customer: true }, { is_supplier: true }, { is_customer: true, is_supplier: true }];

test("the stand-in shows the old fault: inserting a partner next to a new customer is refused", async () => {
  const { client, rows } = fakeDb();
  const { data } = await client.from("customers").insert([{ full_name: "x" }]).select("id").single();
  const second = await client.from("partners").insert([{ name: "x", customer_id: data.id }]).select("id").single();
  assert.match(second.error.message, /unique/);
  assert.deepEqual([rows.customers.length, rows.partners.length], [1, 1]);
});

for (const roles of ROLES) {
  for (const triggers of [true, false]) {
    test(`a new partner is one partner: ${Object.keys(roles).join(" + ")}${triggers ? "" : ", without the database triggers"}`, async () => {
      const { client, rows } = fakeDb({ triggers });
      const id = await savePartner(client, input(roles), null, MESSAGES);
      assert.equal(rows.partners.length, 1);
      const [p] = rows.partners;
      assert.equal(p.id, id);
      assert.equal(p.name, "Xəzər");
      assert.equal(p.iban, "AZ1");
      assert.equal(p.customer_id, rows.customers[0]?.id ?? null);
      assert.equal(p.supplier_id, rows.suppliers[0]?.id ?? null);
      assert.deepEqual([rows.customers.length, rows.suppliers.length], [roles.is_customer ? 1 : 0, roles.is_supplier ? 1 : 0]);
      // One code for the partner and its records.
      assert.equal(new Set([p, ...rows.customers, ...rows.suppliers].map((r) => r.code)).size, 1);
    });
  }
}

test("a role added while editing goes to the same partner", async () => {
  const { client, rows } = fakeDb();
  const id = await savePartner(client, input({ is_customer: true }), null, MESSAGES);
  const existing = { id, customerId: rows.customers[0].id, supplierId: null };
  assert.equal(await savePartner(client, input({ name: "Yeni", is_customer: true, is_supplier: true }), existing, MESSAGES), id);
  assert.deepEqual(rows.partners.map((p) => [p.id, p.name, p.customer_id, p.supplier_id]), [[id, "Yeni", rows.customers[0].id, rows.suppliers[0].id]]);
  assert.deepEqual([rows.customers.length, rows.suppliers.length], [1, 1]);
});

test("a save that fails leaves nothing behind to duplicate", async () => {
  for (const [table, op] of [["suppliers", "insert"], ["partners", "update"], ["partners", "select"]]) {
    let broken = true;
    const { client, rows } = fakeDb({ fail: (t, o) => (broken && t === table && o === op ? "down" : null) });
    await assert.rejects(savePartner(client, input({ is_customer: true, is_supplier: true }), null, MESSAGES), /down/);
    assert.deepEqual([rows.partners.length, rows.customers.length, rows.suppliers.length], [0, 0, 0], `${table} ${op}`);
    broken = false;
    await savePartner(client, input({ is_customer: true, is_supplier: true }), null, MESSAGES);
    assert.equal(rows.partners.length, 1);
  }
});

test("a failed edit keeps the partner and the records it already had", async () => {
  let broken = false;
  const { client, rows } = fakeDb({ fail: (t, o) => (broken && t === "partners" && o === "update" ? "down" : null) });
  const id = await savePartner(client, input({ is_customer: true }), null, MESSAGES);
  broken = true;
  await assert.rejects(savePartner(client, input({ is_customer: true, is_supplier: true }), { id, customerId: rows.customers[0].id, supplierId: null }, MESSAGES), /down/);
  assert.deepEqual(rows.partners.map((p) => p.id), [id]);
  assert.deepEqual([rows.customers.length, rows.suppliers.length], [1, 0]);
});

test("both actions save through savePartner", () => {
  const src = readFileSync(new URL("../src/lib/actions/partners.ts", import.meta.url), "utf8");
  assert.equal(src.match(/await savePartner\(/g).length, 2);
  assert.doesNotMatch(src, /from\("(customers|suppliers)"\)/);
});
