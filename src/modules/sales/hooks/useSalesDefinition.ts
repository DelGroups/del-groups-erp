import { fetchSaleById, fetchSalesListWithMeta } from "../lib/fetchSales";
import { salesDefinition, salesModel } from "../views/sales";
import { withoutOfficialField } from "@/lib/finance/vatUnifiedViews";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { useVatUnifiedOn } from "@/components/invoices/VatUnifiedFlag";

/**
 * The sales view definition (NEW_UI). Rows come from the module's own fetchers, so the new
 * screens show exactly what the classic ones show (cancelled invoices hidden, same columns).
 */
const SALES_MODEL = salesModel({
  fetchAll: async () => {
    const { sales, error } = await fetchSalesListWithMeta();
    if (error) throw new Error(error);
    return sales as unknown as Record<string, unknown>[];
  },
  fetchOne: async (id) => ((await fetchSaleById(id)) as unknown as Record<string, unknown> | null) ?? null,
});
export const SALES_DEFINITION = salesDefinition(SALES_MODEL);
/** MULTI_CURRENCY: with the total in the invoice's own currency. */
export const SALES_DEFINITION_MULTI = salesDefinition(SALES_MODEL, true);

/** VAT-U3 (VAT_UNIFIED): the same screen without the official field; the VAT amount is a default column. */
export const SALES_DEFINITION_VAT_UNIFIED = withoutOfficialField(SALES_DEFINITION, "vat_total");
export const SALES_DEFINITION_MULTI_VAT_UNIFIED = withoutOfficialField(SALES_DEFINITION_MULTI, "vat_total");

/** The sales definition for the current VAT model and currencies. */
export function useSalesDefinition() {
  const vatUnified = useVatUnifiedOn();
  if (useMultiCurrency()) return vatUnified ? SALES_DEFINITION_MULTI_VAT_UNIFIED : SALES_DEFINITION_MULTI;
  return vatUnified ? SALES_DEFINITION_VAT_UNIFIED : SALES_DEFINITION;
}
