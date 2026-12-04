import { fetchPurchaseById, fetchPurchaseList } from "../lib/fetchPurchases";
import { purchasesDefinition, purchasesModel } from "../views/purchases";
import { withoutOfficialField } from "@/lib/finance/vatUnifiedViews";
import { useVatUnifiedOn } from "@/components/invoices/VatUnifiedFlag";

/** The purchases view definition (NEW_UI), read through the module's own fetchers. */
export const PURCHASES_DEFINITION = purchasesDefinition(
  purchasesModel({
    fetchAll: async () => (await fetchPurchaseList()) as unknown as Record<string, unknown>[],
    fetchOne: async (id) => ((await fetchPurchaseById(id)) as unknown as Record<string, unknown> | null) ?? null,
  })
);

/** VAT-U3 (VAT_UNIFIED): the same screen without the official field; the VAT amount is a default column. */
export const PURCHASES_DEFINITION_VAT_UNIFIED = withoutOfficialField(PURCHASES_DEFINITION, "vat_amount");

/** The purchases definition for the current VAT model. */
export function usePurchasesDefinition() {
  return useVatUnifiedOn() ? PURCHASES_DEFINITION_VAT_UNIFIED : PURCHASES_DEFINITION;
}
