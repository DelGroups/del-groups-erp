import type { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { normalizeProductionType, type ProductionOrder } from "./types";
import { formatRpcError } from "@/lib/forms/rpcErrors";
import { azMessages, enMessages, ruMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";

type Translate = (key: string, params?: Record<string, string | number>) => string;
/** Without a translator the messages are Azerbaijani, as before I18N-3. */
const azT: Translate = (key, params) => translate(azMessages, key, params);
/** "Təhvil xətası:" in every language, to recognise an already prefixed message. */
const DELIVERY_ERROR_PREFIXES = [azMessages, enMessages, ruMessages].map((messages) =>
  translate(messages, "production.deliveryErrors.prefix", { message: "" }).trimEnd()
);

/** Untyped admin client — production RPC may not be in generated Database types yet. */
type DbClient = Awaited<ReturnType<typeof createSupabaseAdminClient>>;

export type ProductionDeliveryResult =
  | {
      ok: true;
      saleId: string | null;
      docNo: string;
      productId: string;
      orderType: "Custom" | "Series";
      alreadyCompleted: boolean;
      invoiceCreated: boolean;
      eventId?: string;
    }
  | { ok: false; error: string };

type DeliveryRpcPayload = {
  success?: boolean;
  error?: string;
  order_type?: string;
  sale_id?: string;
  doc_no?: string;
  product_id?: string;
  already_completed?: boolean;
  invoice_created?: boolean;
  event_id?: string;
};

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function rpcErrorMessage(
  error: { message?: string | null; details?: string | null; hint?: string | null },
  t: Translate
): string {
  const parts = [error.message, error.details, error.hint].filter(Boolean);
  return parts.join(" — ") || t("production.deliveryErrors.rpcError");
}

function payloadErrorMessage(payload: DeliveryRpcPayload | null, t: Translate): string | null {
  if (!payload || payload.success === false) {
    if (typeof payload?.error === "string" && payload.error.trim()) return payload.error.trim();
    if (payload && payload.success === false) return t("production.deliveryErrors.rpcFailed");
  }
  return null;
}

function materialsIssuedPreflight(order: ProductionOrder, t: Translate): { ok: true } | { ok: false; error: string } {
  if (!order.materials.length) {
    return { ok: false, error: t("production.deliveryErrors.noBomMaterials") };
  }
  const pending = order.materials.filter((row) => !row.issued);
  if (pending.length) {
    return { ok: false, error: t("production.deliveryErrors.materialsPending") };
  }
  return { ok: true };
}

function assertCustomDeliveryPreflight(
  order: ProductionOrder,
  accountId: string | null | undefined,
  t: Translate
): { ok: true } | { ok: false; error: string } {
  if (normalizeProductionType(order.type) !== "Custom") {
    return { ok: false, error: t("production.errors.deliveryCustomOnly") };
  }
  if (!order.customer_id) {
    return { ok: false, error: t("production.deliveryErrors.customerRequired") };
  }
  if (num(order.total_project_price) <= 0) {
    return { ok: false, error: t("production.orderModal.priceRequired") };
  }
  const materials = materialsIssuedPreflight(order, t);
  if (!materials.ok) return materials;
  if (num(order.advance_payment) > 0 && !accountId) {
    return { ok: false, error: t("production.deliveryErrors.advanceAccountRequired") };
  }
  return { ok: true };
}

function assertSeriesDeliveryPreflight(
  order: ProductionOrder,
  t: Translate
): { ok: true } | { ok: false; error: string } {
  if (normalizeProductionType(order.type) !== "Series") {
    return { ok: false, error: t("production.deliveryErrors.seriesOnly") };
  }
  if (!order.finished_product_id) {
    return { ok: false, error: t("production.deliveryErrors.seriesNoProduct") };
  }
  if (!order.finished_goods_posted) {
    return { ok: false, error: t("production.deliveryErrors.finishedGoodsNotPosted") };
  }
  return materialsIssuedPreflight(order, t);
}

function resolveSeriesSaleAmount(order: ProductionOrder, sellPrice?: number | null): number {
  const qty = Math.max(1, num(order.quantity));
  const projectPrice = num(order.total_project_price);
  if (projectPrice > 0) return projectPrice + num(order.installation_fee);
  const unitSell = num(sellPrice);
  if (unitSell <= 0) return 0;
  return unitSell * qty + num(order.installation_fee);
}

/**
 * Atomic production delivery — Custom MTO and Series via `process_production_delivery_event`.
 */
export async function completeProductionDelivery(
  admin: DbClient,
  orderId: string,
  accountId?: string | null,
  order?: ProductionOrder,
  t: Translate = azT
): Promise<ProductionDeliveryResult> {
  const orderType = order ? normalizeProductionType(order.type) : null;

  if (order && orderType === "Custom") {
    const preflight = assertCustomDeliveryPreflight(order, accountId, t);
    if (!preflight.ok) return preflight;
  }

  if (order && orderType === "Series") {
    const preflight = assertSeriesDeliveryPreflight(order, t);
    if (!preflight.ok) return preflight;

    if (order.customer_id) {
      const amount = resolveSeriesSaleAmount(order);
      if (amount <= 0) {
        return {
          ok: false,
          error: t("production.deliveryErrors.seriesSalePriceZero"),
        };
      }
      if (num(order.advance_payment) > 0 && !accountId) {
        return { ok: false, error: t("production.deliveryErrors.advanceAccountRequired") };
      }
    }
  }

  const { data, error } = await admin.rpc("process_production_delivery_event", {
    p_order_id: orderId,
    p_account_id: accountId || undefined,
  });

  if (error) {
    return { ok: false, error: rpcErrorMessage(error, t) };
  }

  const payload = (data ?? null) as DeliveryRpcPayload | null;
  const payloadError = payloadErrorMessage(payload, t);
  if (payloadError) {
    return { ok: false, error: payloadError };
  }

  const resolvedType = (payload?.order_type || orderType || "Custom") as "Custom" | "Series";
  const invoiceCreated = Boolean(payload?.invoice_created ?? resolvedType === "Custom");
  const saleId = payload?.sale_id ? String(payload.sale_id) : null;

  if (invoiceCreated && !saleId) {
    return { ok: false, error: t("production.deliveryErrors.noSaleId") };
  }

  return {
    ok: true,
    saleId,
    docNo: payload?.doc_no ? String(payload.doc_no) : order?.order_no || saleId || orderId,
    productId: payload?.product_id ? String(payload.product_id) : order?.finished_product_id || "",
    orderType: resolvedType,
    alreadyCompleted: Boolean(payload?.already_completed),
    invoiceCreated,
    eventId: payload?.event_id ? String(payload.event_id) : undefined,
  };
}

/** @deprecated Use completeProductionDelivery */
export async function completeSeriesProductionDelivery(
  admin: DbClient,
  orderId: string,
  accountId?: string | null,
  order?: ProductionOrder
): Promise<ProductionDeliveryResult> {
  return completeProductionDelivery(admin, orderId, accountId, order);
}

/** @deprecated Use completeProductionDelivery */
export async function completeCustomProductionDelivery(
  admin: DbClient,
  orderId: string,
  accountId?: string | null,
  order?: ProductionOrder
): Promise<ProductionDeliveryResult> {
  return completeProductionDelivery(admin, orderId, accountId, order);
}

export function validateSeriesDeliveryPreflight(
  order: ProductionOrder,
  sellPrice?: number | null,
  t: Translate = azT
): { ok: true } | { ok: false; error: string } {
  const base = assertSeriesDeliveryPreflight(order, t);
  if (!base.ok) return base;

  if (order.customer_id) {
    const amount = resolveSeriesSaleAmount(order, sellPrice);
    if (amount <= 0) {
      return {
        ok: false,
        error: t("production.deliveryErrors.seriesPriceMissing"),
      };
    }
  }

  return { ok: true };
}

export function validateCustomDeliveryPreflight(
  order: ProductionOrder,
  form: {
    totalProjectPrice: number;
    advancePayment: number;
    advanceAccountId?: string | null;
  },
  t: Translate = azT
): { ok: true } | { ok: false; error: string } {
  if (normalizeProductionType(order.type) !== "Custom") {
    return { ok: false, error: t("production.deliveryErrors.customOnly") };
  }
  if (!order.customer_id) {
    return { ok: false, error: t("production.deliveryErrors.customerRequired") };
  }
  if (form.totalProjectPrice <= 0) {
    return { ok: false, error: t("production.orderModal.priceRequired") };
  }
  const materials = materialsIssuedPreflight(order, t);
  if (!materials.ok) return materials;
  if (form.advancePayment > 0 && !form.advanceAccountId) {
    return { ok: false, error: t("production.deliveryErrors.advanceAccountRequired") };
  }
  return { ok: true };
}

export function formatDeliveryActionError(
  raw: string | null | undefined,
  t?: (key: string, params?: Record<string, string | number>) => string
): string {
  const tr = t ?? azT;
  const message = raw?.trim() || tr("production.deliveryErrors.unknown");
  const prefix = DELIVERY_ERROR_PREFIXES.find((p) => message.startsWith(p));
  const normalized = prefix ? message.slice(prefix.length).trimStart() : message;
  const friendly = t ? formatRpcError(normalized, t) : normalized;
  return prefix ? message : tr("production.deliveryErrors.prefix", { message: friendly });
}
