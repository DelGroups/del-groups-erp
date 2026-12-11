import { azMessages, enMessages, ruMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";
import { ACTION_AUTH_MESSAGE_KEYS } from "@/lib/auth/actionAuthCodes";
import { parseStockShortage } from "@/lib/sales/saleStock";
import { KIT_NOT_STOCKED_CODE, kitNotStockedName } from "@/lib/products/kitStock";

export type TFunction = (key: string, params?: Record<string, string | number>) => string;

/**
 * The shared "forbidden" auth error (code `forbidden`, src/lib/auth/actionAuthCodes.ts) as it reaches the
 * client: its text in any language, since the server writes it in the request user's language.
 */
const FORBIDDEN_TEXTS = new Set(
  [azMessages, enMessages, ruMessages].map((messages) => translate(messages, ACTION_AUTH_MESSAGE_KEYS.forbidden))
);

/** A message key's text in az, en and ru. */
function textsOf(...keys: string[]): Set<string> {
  return new Set(
    keys.flatMap((key) => [azMessages, enMessages, ruMessages].map((messages) => translate(messages, key)))
  );
}

/**
 * Production delivery preflight messages (src/modules/production/lib/delivery.ts) are written in the user's
 * language; the rules below matched their Azerbaijani text, so they also match the en/ru text by key.
 */
const DELIVERY_MATERIALS_PENDING = textsOf("production.deliveryErrors.materialsPending");
const DELIVERY_FINISHED_NOT_POSTED = textsOf("production.deliveryErrors.finishedGoodsNotPosted");
const DELIVERY_ADVANCE_ACCOUNT = textsOf("production.deliveryErrors.advanceAccountRequired");
const DELIVERY_PRICE = textsOf("production.orderModal.priceRequired", "production.deliveryErrors.seriesSalePriceZero");
/** Delivery messages whose Azerbaijani text starts with "Təhvil" are shown as they are, in every language. */
const DELIVERY_PASS_THROUGH = textsOf(
  "production.deliveryErrors.customerRequired",
  "production.deliveryErrors.rpcError",
  "production.deliveryErrors.rpcFailed",
  "production.deliveryErrors.noSaleId"
);

type RpcErrorRule = {
  match: (raw: string) => boolean;
  key: string;
  params?: (raw: string) => Record<string, string | number> | undefined;
};

const RPC_ERROR_RULES: RpcErrorRule[] = [
  // CUR-1: only some forms post to accounts in another currency; a used account keeps its currency.
  { match: (raw) => raw.includes("foreign_account_blocked"), key: "rpcErrors.foreignAccountBlocked" },
  { match: (raw) => raw.includes("account_currency_locked"), key: "rpcErrors.accountCurrencyLocked" },
  // CUR-2: an amount in another currency.
  { match: (raw) => raw.includes("fc_rate_required"), key: "rpcErrors.fcRateRequired" },
  { match: (raw) => raw.includes("fc_amount_mismatch"), key: "rpcErrors.fcAmountMismatch" },
  { match: (raw) => raw.includes("fc_same_currency"), key: "rpcErrors.fcSameCurrency" },
  // KIT-2: stock_move refuses a combined product (kit); it names the kit.
  {
    match: (raw) => raw.includes(`${KIT_NOT_STOCKED_CODE}:`),
    key: "rpcErrors.kitNotStocked",
    params: (raw) => ({ name: kitNotStockedName(raw) ?? "" }),
  },
  // VAT-U1 refusals of save_sales_invoice_draft (before the generic "forbidden" rule).
  ...(["vat_required_legal", "vat_change_forbidden", "vat_reason_required", "vat_rate_invalid"] as const).map(
    (code): RpcErrorRule => ({ match: (raw) => raw.startsWith(`${code}:`) || raw === code, key: `invoice.vatUnified.errors.${code}` })
  ),
  {
    match: (raw) =>
      /materials_pending|material sətirləri verilməlidir|Bütün material|Bütün BOM materialları|Bütün xammal/i.test(
        raw
      ) || DELIVERY_MATERIALS_PENDING.has(raw),
    key: "rpcErrors.materialsPending",
  },
  {
    match: (raw) =>
      /insufficient_finished_stock|Hazır məhsul stok|finished_goods_not_posted|Hazır məhsul anbara yazılmayıb/i.test(
        raw
      ) || DELIVERY_FINISHED_NOT_POSTED.has(raw),
    key: "rpcErrors.insufficientFinishedStock",
  },
  // PRODUCT-UNITS: "unit_not_allowed: product: unit" (a unit the product is not bought / sold in).
  {
    match: (raw) => /unit_not_allowed: .+: /.test(raw),
    key: "rpcErrors.unitNotAllowed",
    params: (raw) => {
      const m = /unit_not_allowed: ([\s\S]+): ([^:]+)$/.exec(raw);
      return { product: m?.[1] ?? "", unit: m?.[2] ?? "" };
    },
  },
  // PIECES-GENERAL
  ...(["pieces_required", "pieces_gone", "cut_mode_has_pieces", "writeoff_of_sale"] as const).map((code) => ({
    match: (raw: string) => raw.includes(`${code}:`),
    key: `rpcErrors.${code.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`,
    params: (raw: string) => ({ name: new RegExp(`${code}:\\s*([^"\\n]+)`).exec(raw)?.[1]?.trim() ?? "" }),
  })),
  // KIT-3: the database names the product, the warehouse and the quantities; so does the message.
  {
    match: (raw) => parseStockShortage(raw) !== null,
    key: "invoice.stockShortage",
    params: (raw) => parseStockShortage(raw) ?? {},
  },
  { match: (raw) => raw.includes("consignment_invoice_locked:"), key: "rpcErrors.consignmentInvoiceLocked" },
  {
    match: (raw) => /insufficient_stock|Stok kifayət etmir|stok kifayət/i.test(raw),
    key: "rpcErrors.insufficientStock",
  },
  {
    match: (raw) => /chk_products_stock_positive|qalığı mənfi|stock_positive/i.test(raw),
    key: "rpcErrors.stockCannotBeNegative",
  },
  {
    match: (raw) => /customer_required|Müştəri seçilməlidir|Təhvil üçün müştəri/i.test(raw),
    key: "rpcErrors.customerRequired",
  },
  {
    match: (raw) => /order_not_ready|yalnız «Hazır» statusundan/i.test(raw),
    key: "rpcErrors.orderNotReady",
  },
  {
    match: (raw) => /advance_account_required|Avans ödənişi üçün kassa/i.test(raw) || DELIVERY_ADVANCE_ACCOUNT.has(raw),
    key: "rpcErrors.advanceAccountRequired",
  },
  {
    match: (raw) => /invalid_total_price|Layihə qiyməti|Satış qiyməti sıfırdan/i.test(raw) || DELIVERY_PRICE.has(raw),
    key: "rpcErrors.invalidTotalPrice",
  },
  {
    match: (raw) => /forbidden|İcazəniz yoxdur/i.test(raw) || FORBIDDEN_TEXTS.has(raw),
    key: "rpcErrors.forbidden",
  },
  {
    match: (raw) => /overpayment|Qalan borc/i.test(raw),
    key: "rpcErrors.overpayment",
  },
  {
    match: (raw) =>
      /sales_invoice_number_key|duplicate key.*invoice_number/i.test(raw),
    key: "rpcErrors.duplicateInvoiceNumber",
  },
  {
    // gl_account_for_role(): no active ledger account is assigned to the role (COA-1).
    match: (raw) => /gl_role_missing:/.test(raw),
    key: "rpcErrors.glRoleMissing",
    params: (raw) => ({ role: /gl_role_missing:([a-z0-9_]*)/.exec(raw)?.[1] ?? "" }),
  },
];

/**
 * Database errors read "code: text" (RAISE EXCEPTION USING MESSAGE = 'overpaid: Ödənilən məbləğ ...'): the code is for
 * the mapping rules, the text for the user. Splits them; a message without a code gives code null.
 */
export function splitRpcErrorCode(raw: string): { code: string | null; text: string } {
  const m = /^([a-z][a-z0-9_]*): ([\s\S]+)$/.exec(raw);
  return m ? { code: m[1], text: m[2] } : { code: null, text: raw };
}

/** Map Postgres / RPC error strings to localized user-facing messages. */
export function formatRpcError(rawError: string | null | undefined, t: TFunction): string {
  const raw = rawError?.trim() || "";
  if (!raw) return t("common.error");
  const { text } = splitRpcErrorCode(raw);

  if (text.startsWith("Təhvil") || DELIVERY_PASS_THROUGH.has(text)) {
    return text;
  }

  for (const rule of RPC_ERROR_RULES) {
    if (rule.match(raw)) {
      return t(rule.key, rule.params?.(raw));
    }
  }

  if (/^[a-z_]+$/i.test(raw) && raw.includes("_")) {
    const key = `rpcErrors.${raw}`;
    const translated = t(key);
    if (translated !== key) return translated;
  }

  return text;
}
