/**
 * CONS-1: refusals of create_consignment_return_atomic() ("code: text") turned into the Returns screen's
 * existing messages. Anything else is shown as the database wrote it.
 */
export type ConsignmentReturnErrorKey = {
  key: string;
  params?: Record<string, string | number>;
};

export function consignmentReturnErrorKey(raw: string | null | undefined): ConsignmentReturnErrorKey | null {
  const text = raw?.trim() || "";
  if (!text) return null;
  if (text.startsWith("not_in_partner_stock:")) return { key: "consignments.errors.notInPartnerStock" };
  const remaining = /^remaining_qty: ([\s\S]+): tərəfdaşda qalan ([0-9.]+)$/.exec(text);
  if (remaining) {
    return { key: "consignments.errors.remainingQty", params: { name: remaining[1], remaining: remaining[2] } };
  }
  if (text.startsWith("items_required:")) return { key: "consignments.errors.selectReturnProduct" };
  if (text.startsWith("warehouse_required:")) return { key: "inventory.filters.warehouse" };
  if (text.startsWith("partner_required:")) return { key: "partners.selectPartner" };
  if (text.startsWith("forbidden:")) return { key: "rpcErrors.forbidden" };
  return null;
}
