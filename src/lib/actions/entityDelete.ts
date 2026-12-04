"use server";
import { serverT } from "@/i18n/server";

import { requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import {
  voidPurchaseInvoiceDirect,
  voidSaleInvoiceDirect,
} from "@/lib/invoices/voidInvoiceDirect";
import {
  friendlyProductDeleteError,
  purgeProductDependencies,
} from "@/lib/products/deleteProductService";

export type DeleteActionResult = { success: boolean; error?: string };

export async function voidSaleAction(saleId: string): Promise<DeleteActionResult> {
  return voidSaleInvoiceDirect(saleId);
}

export async function voidPurchaseAction(purchaseId: string): Promise<DeleteActionResult> {
  return voidPurchaseInvoiceDirect(purchaseId);
}

/** @deprecated Use voidPurchaseAction — kept for imports during transition */
export async function deletePurchaseAction(purchaseId: string): Promise<DeleteActionResult> {
  return voidPurchaseAction(purchaseId);
}

export async function deleteCustomerAction(customerId: string): Promise<DeleteActionResult> {
  if (!customerId?.trim()) return { success: false, error: (await serverT())("entityDelete.errors.customerNotFound") };

  const client = await createSupabaseServerClient();
  const { data: customer } = await client
    .from("customers")
    .select("balance, full_name")
    .eq("id", customerId)
    .single();

  if (!customer) return { success: false, error: (await serverT())("entityDelete.errors.customerNotFound") };
  if (Number(customer.balance) > 0.001) {
    return { success: false, error: (await serverT())("entityDelete.errors.customerHasDebt") };
  }

  const { count } = await client
    .from("sales")
    .select("id", { count: "exact", head: true })
    .eq("customer_id", customerId);

  if ((count ?? 0) > 0) {
    return { success: false, error: (await serverT())("entityDelete.errors.customerHasSales") };
  }

  const { error } = await client.from("customers").delete().eq("id", customerId);
  return error ? { success: false, error: error.message } : { success: true };
}

export async function deleteSupplierAction(supplierId: string): Promise<DeleteActionResult> {
  if (!supplierId?.trim()) return { success: false, error: (await serverT())("entityDelete.errors.supplierNotFound") };

  const client = await createSupabaseServerClient();
  const { count } = await client
    .from("purchases")
    .select("id", { count: "exact", head: true })
    .eq("supplier_id", supplierId);

  if ((count ?? 0) > 0) {
    return { success: false, error: (await serverT())("entityDelete.errors.supplierHasPurchases") };
  }

  const { error } = await client.from("suppliers").delete().eq("id", supplierId);
  return error ? { success: false, error: error.message } : { success: true };
}

export async function deleteProductAction(productId: string): Promise<DeleteActionResult> {
  if (!productId?.trim()) return { success: false, error: (await serverT())("stockTransfer.errors.productNotFound") };

  try {
    await requirePermissionAction("can_manage_products");
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : (await serverT())("entityDelete.errors.noPermission"),
    };
  }

  const admin = await createSupabaseAdminClient();

  const { count: saleItemCount } = await admin
    .from("sale_items")
    .select("id", { count: "exact", head: true })
    .eq("product_id", productId);

  if ((saleItemCount ?? 0) > 0) {
    return { success: false, error: (await serverT())("entityDelete.errors.productHasSales") };
  }

  const { count: purchaseItemCount } = await admin
    .from("purchase_items")
    .select("id", { count: "exact", head: true })
    .eq("product_id", productId);

  if ((purchaseItemCount ?? 0) > 0) {
    return { success: false, error: (await serverT())("entityDelete.errors.productHasPurchases") };
  }

  const purge = await purgeProductDependencies(admin, productId, await serverT());
  if (!purge.success) {
    return { success: false, error: friendlyProductDeleteError(purge.error ?? "", await serverT()) };
  }

  const { error } = await admin.from("products").delete().eq("id", productId);
  if (error) {
    return { success: false, error: friendlyProductDeleteError(error.message, await serverT()) };
  }
  return { success: true };
}

export async function deleteContractAction(contractId: string): Promise<DeleteActionResult> {
  if (!contractId?.trim()) return { success: false, error: (await serverT())("entityDelete.errors.contractNotFound") };

  const client = await createSupabaseServerClient();
  const { count: salesCount } = await client
    .from("sales")
    .select("id", { count: "exact", head: true })
    .eq("contract_id", contractId);

  if ((salesCount ?? 0) > 0) {
    return { success: false, error: (await serverT())("entityDelete.errors.contractHasSales") };
  }

  const { count: purchaseCount } = await client
    .from("purchases")
    .select("id", { count: "exact", head: true })
    .eq("contract_id", contractId);

  if ((purchaseCount ?? 0) > 0) {
    return { success: false, error: (await serverT())("entityDelete.errors.contractHasPurchases") };
  }

  const { error } = await client.from("contracts").delete().eq("id", contractId);
  return error ? { success: false, error: error.message } : { success: true };
}
