import type { PurchaseRecord } from "@/types/database.types";
import { contractRefText } from "@/lib/finance/contractRef";
import { fetchContractById } from "@/modules/contracts";

/**
 * VAT-U4 (VAT_UNIFIED): the purchase with its linked contract's number and date (contract_ref) for the
 * print. Flag off, or no contract: the purchase as it is.
 */
export async function withContractRef(purchase: PurchaseRecord, vatUnified: boolean): Promise<PurchaseRecord> {
  if (!vatUnified || !purchase.contract_id) return purchase;
  const contract = await fetchContractById(purchase.contract_id);
  return { ...purchase, contract_ref: contractRefText(contract) };
}
