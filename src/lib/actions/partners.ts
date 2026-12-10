"use server";
import { serverT } from "@/i18n/server";

import {
  ActionAuthError,
  requirePermissionAction,
} from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { savePartner, type SavePartnerMessages } from "@/lib/partners/savePartner";
import type { PartnerFormInput } from "@/lib/partners/types";

export type PartnerActionResult<T = void> =
  | { success: true; data?: T }
  | { success: false; error: string };

function trim(value: string | undefined | null): string {
  return (value || "").trim();
}

async function saveMessages(): Promise<SavePartnerMessages> {
  const t = await serverT();
  return {
    customerFailed: t("customers.quickAdd.createFailed"),
    supplierFailed: t("purchases.quickSupplier.createFailed"),
    partnerFailed: t("partners.errors.createFailed"),
  };
}

export async function createPartnerAction(
  input: PartnerFormInput
): Promise<PartnerActionResult<{ id: string }>> {
  try {
    await requirePermissionAction("can_manage_customers");
    if (!trim(input.name)) return { success: false, error: (await serverT())("partners.nameRequired") };
    if (!input.is_customer && !input.is_supplier) {
      return { success: false, error: (await serverT())("partners.roleRequired") };
    }

    const admin = await createSupabaseAdminClient();
    const id = await savePartner(admin, input, null, await saveMessages());
    return { success: true, data: { id } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("partners.errors.generic") };
  }
}

export async function updatePartnerAction(
  partnerId: string,
  input: PartnerFormInput
): Promise<PartnerActionResult> {
  try {
    await requirePermissionAction("can_manage_customers");
    if (!trim(input.name)) return { success: false, error: (await serverT())("partners.nameRequired") };
    if (!input.is_customer && !input.is_supplier) {
      return { success: false, error: (await serverT())("partners.roleRequired") };
    }

    const admin = await createSupabaseAdminClient();
    const { data: existing, error: fetchError } = await admin
      .from("partners")
      .select("id, customer_id, supplier_id")
      .eq("id", partnerId)
      .eq("is_deleted", false)
      .maybeSingle();

    if (fetchError || !existing) return { success: false, error: (await serverT())("partners.errors.notFound") };

    await savePartner(
      admin,
      input,
      { id: partnerId, customerId: (existing.customer_id as string) || null, supplierId: (existing.supplier_id as string) || null },
      await saveMessages()
    );
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("partners.errors.generic") };
  }
}

export async function deletePartnerAction(partnerId: string): Promise<PartnerActionResult> {
  try {
    await requirePermissionAction("can_manage_customers");
    const admin = await createSupabaseAdminClient();

    const [{ count: salesCount }, { count: purchasesCount }] = await Promise.all([
      admin
        .from("sales")
        .select("id", { count: "exact", head: true })
        .eq("partner_id", partnerId),
      admin
        .from("purchases")
        .select("id", { count: "exact", head: true })
        .eq("partner_id", partnerId),
    ]);

    if ((salesCount ?? 0) > 0 || (purchasesCount ?? 0) > 0) {
      return {
        success: false,
        error: (await serverT())("partners.errors.hasDocuments"),
      };
    }

    const { error } = await admin
      .from("partners")
      .update({ is_deleted: true, deleted_at: new Date().toISOString() })
      .eq("id", partnerId);

    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("partners.errors.generic") };
  }
}

export async function mergePartnersAction(
  sourcePartnerId: string,
  targetPartnerId: string
): Promise<PartnerActionResult<{ salesMoved: number; purchasesMoved: number }>> {
  try {
    await requirePermissionAction("can_manage_customers");
    const admin = await createSupabaseAdminClient();

    const { data, error } = await admin.rpc("merge_partners", {
      p_source_partner_id: sourcePartnerId,
      p_target_partner_id: targetPartnerId,
    });

    if (error) return { success: false, error: error.message };

    const payload = (data || {}) as {
      sales_moved?: number;
      purchases_moved?: number;
    };

    return {
      success: true,
      data: {
        salesMoved: Number(payload.sales_moved) || 0,
        purchasesMoved: Number(payload.purchases_moved) || 0,
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("partners.errors.mergeFailed") };
  }
}
