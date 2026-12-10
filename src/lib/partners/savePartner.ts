/**
 * Creating and editing a partner together with its customer / supplier records.
 *
 * The database makes a partner of its own for every new customer and supplier
 * (trg_ensure_partner_for_customer / _supplier), and a customer or supplier may belong to one partner
 * only. So a partner is never inserted next to a role record just created: the one the trigger made is
 * taken over, and any other it made is removed, as public.party_add_role does.
 *
 * Its three or four writes are not one transaction. When one fails, the records this save created are
 * removed again, so that trying again does not leave duplicates.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import type { PartnerFormInput } from "./types";

type Admin = SupabaseClient<Database>;

export interface SavePartnerMessages {
  customerFailed: string;
  supplierFailed: string;
  partnerFailed: string;
}

/** The partner being edited; null for a new one. */
export interface ExistingPartner {
  id: string;
  customerId: string | null;
  supplierId: string | null;
}

function trim(value: string | undefined | null): string {
  return (value || "").trim();
}

function partnerCode(input: PartnerFormInput): string {
  return trim(input.code) || `PTR-${Date.now().toString(36).slice(-6).toUpperCase()}`;
}

function customerPayload(input: PartnerFormInput, code: string) {
  const name = trim(input.name);
  return {
    code,
    full_name: name,
    name,
    phone: trim(input.phone) || null,
    company_name: name,
    address: trim(input.address) || null,
    voen: trim(input.voen) || null,
    entity_type: trim(input.voen) ? "legal" : "physical",
  };
}

function supplierPayload(input: PartnerFormInput, code: string) {
  const name = trim(input.name);
  return {
    full_name: name,
    company_name: name,
    phone: trim(input.phone) || null,
    address: trim(input.address) || null,
    voen: trim(input.voen) || null,
    entity_type: trim(input.voen) ? "legal" : "physical",
    code,
  };
}

function partnerPayload(input: PartnerFormInput, code: string, customerId: string | null, supplierId: string | null) {
  const name = trim(input.name);
  return {
    name,
    full_name: name,
    company_name: name,
    code,
    phone: trim(input.phone) || null,
    email: trim(input.email) || null,
    address: trim(input.address) || null,
    voen: trim(input.voen) || null,
    bank_name: trim(input.bank_name) || null,
    iban: trim(input.iban) || null,
    credit_limit: Math.max(0, Number(input.credit_limit) || 0),
    is_customer: input.is_customer,
    is_supplier: input.is_supplier,
    customer_id: input.is_customer ? customerId : null,
    supplier_id: input.is_supplier ? supplierId : null,
    entity_type: trim(input.voen) ? "legal" : "physical",
    is_deleted: false,
  };
}

async function saveCustomer(admin: Admin, input: PartnerFormInput, code: string, id: string | null, failed: string): Promise<string> {
  const payload = customerPayload(input, code);
  if (id) {
    const { error } = await admin.from("customers").update(payload).eq("id", id);
    if (error) throw new Error(error.message);
    return id;
  }
  const { data, error } = await admin
    .from("customers")
    .insert([{ ...payload, balance: 0 }])
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message || failed);
  return data.id as string;
}

async function saveSupplier(admin: Admin, input: PartnerFormInput, code: string, id: string | null, failed: string): Promise<string> {
  const payload = supplierPayload(input, code);
  if (id) {
    const { error } = await admin.from("suppliers").update(payload).eq("id", id);
    if (error) throw new Error(error.message);
    return id;
  }
  const { data, error } = await admin
    .from("suppliers")
    .insert([{ ...payload, balance: 0 }])
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message || failed);
  return data.id as string;
}

/** The partner the database made for a role record created in this save, if any. */
async function partnerMadeFor(admin: Admin, column: "customer_id" | "supplier_id", id: string): Promise<string | null> {
  const { data, error } = await admin.from("partners").select("id").eq(column, id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.id as string | undefined) ?? null;
}

/** Best effort: removes what a failed save created, with the partners the database made for it. */
async function undoCreated(admin: Admin, createdCustomer: string | null, createdSupplier: string | null, keepPartner: string | null): Promise<void> {
  for (const [column, id] of [["customer_id", createdCustomer], ["supplier_id", createdSupplier]] as const) {
    if (!id) continue;
    let remove = admin.from("partners").delete().eq(column, id);
    if (keepPartner) remove = remove.neq("id", keepPartner);
    await remove;
  }
  if (createdCustomer) await admin.from("customers").delete().eq("id", createdCustomer);
  if (createdSupplier) await admin.from("suppliers").delete().eq("id", createdSupplier);
}

/** Saves a partner and its role records; returns the partner's id. Throws with a message for the user. */
export async function savePartner(
  admin: Admin,
  input: PartnerFormInput,
  existing: ExistingPartner | null,
  messages: SavePartnerMessages
): Promise<string> {
  const code = partnerCode(input);
  let customerId = existing?.customerId ?? null;
  let supplierId = existing?.supplierId ?? null;
  let createdCustomer: string | null = null;
  let createdSupplier: string | null = null;

  try {
    if (input.is_customer) {
      const before = customerId;
      customerId = await saveCustomer(admin, input, code, before, messages.customerFailed);
      if (!before) createdCustomer = customerId;
    }
    if (input.is_supplier) {
      const before = supplierId;
      supplierId = await saveSupplier(admin, input, code, before, messages.supplierFailed);
      if (!before) createdSupplier = supplierId;
    }

    const made = [
      createdCustomer ? await partnerMadeFor(admin, "customer_id", createdCustomer) : null,
      createdSupplier ? await partnerMadeFor(admin, "supplier_id", createdSupplier) : null,
    ].filter((id): id is string => id !== null);
    const partnerId = existing?.id ?? made[0] ?? null;

    // One partner keeps both roles; the other ones the database made would hold its customer / supplier.
    for (const id of made) {
      if (id === partnerId) continue;
      const { error } = await admin.from("partners").delete().eq("id", id);
      if (error) throw new Error(error.message);
    }

    const payload = partnerPayload(input, code, customerId, supplierId);
    if (partnerId) {
      const { error } = await admin.from("partners").update(payload).eq("id", partnerId);
      if (error) throw new Error(error.message);
      return partnerId;
    }
    const { data, error } = await admin.from("partners").insert([payload]).select("id").single();
    if (error || !data) throw new Error(error?.message || messages.partnerFailed);
    return data.id as string;
  } catch (err) {
    await undoCreated(admin, createdCustomer, createdSupplier, existing?.id ?? null);
    throw err;
  }
}
