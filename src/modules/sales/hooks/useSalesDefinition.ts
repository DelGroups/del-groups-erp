import { fetchSaleById, fetchSalesListWithMeta } from "../lib/fetchSales";
import { salesDefinition, salesModel } from "../views/sales";
import { withoutOfficialField } from "@/lib/finance/vatUnifiedViews";
import { useVatUnifiedOn } from "@/components/invoices/VatUnifiedFlag";

/**
 * The sales view definition (NEW_UI). Rows come from the module's own fetchers, so the new
 * screens show exactly what the classic ones show (cancelled invoices hidden, same columns).
 */
export const SALES_DEFINITION = salesDefinition(
  salesModel({
    fetchAll: async () => {
      const { sales, error } = await fetchSalesListWithMeta();
      if (error) throw new Error(error);
      return sales as unknown as Record<string, unknown>[];
    },
    fetchOne: async (id) => ((await fetchSaleById(id)) as unknown as Record<string, unknown> | null) ?? null,
  })
);

/** VAT-U3 (VAT_UNIFIED): the same screen without the official field; the VAT amount is a default column. */
export const SALES_DEFINITION_VAT_UNIFIED = withoutOfficialField(SALES_DEFINITION, "vat_total");

/** The sales definition for the current VAT model. */
export function useSalesDefinition() {
  return useVatUnifiedOn() ? SALES_DEFINITION_VAT_UNIFIED : SALES_DEFINITION;
}
