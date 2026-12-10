"use server";
import { serverT } from "@/i18n/server";

import { createSupabaseServerClient, getServerAuthContext } from "@/lib/supabaseServer";
import {
  ActionAuthError,
  mapRpcError,
  requirePermissionAction,
} from "@/lib/auth/serverActionAuth";
import { userHasPermission } from "@/lib/auth/routePermissions";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { createProductionOrderAction } from "@/modules/production";
import {
  CRM_CONFIG_KEY,
  defaultDealStageId,
  isKnownStageId,
  parseCrmConfig,
  stageIdByKind,
  type CrmConfig,
} from "../lib/config";
import {
  calcQuotationLine,
  calcQuotationTotals,
  QUOTATION_STATUSES,
  type QuotationItem,
  type QuotationStatus,
} from "@/types/database.types";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import { isSystemCurrency } from "@/lib/currency/rates";
import { quotationColumns } from "../lib/quotationCurrency";
import type { TablesUpdate } from "@/types/supabase.generated";
import { toJson } from "@/lib/supabase/json";

type ActionResult<T = void> = { success: boolean; error?: string; data?: T };

function normalizeItems(raw: unknown): QuotationItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      const row = (entry || {}) as Record<string, unknown>;
      const quantity = Number(row.quantity) || 0;
      const costPrice = Number(row.cost_price) || 0;
      const marginPercent = Number(row.margin_percent) || 0;
      const priced = calcQuotationLine(quantity, costPrice, marginPercent);
      return {
        product_id: typeof row.product_id === "string" && isValidUuid(row.product_id) ? row.product_id : null,
        product_code: clampString(String(row.product_code || ""), 40),
        product_name: clampString(String(row.product_name || ""), 200),
        unit: clampString(String(row.unit || "Ədəd"), 20) || "Ədəd",
        quantity,
        cost_price: costPrice,
        margin_percent: marginPercent,
        unit_price: priced.unitPrice,
        line_total: priced.lineTotal,
      };
    })
    .filter((item) => item.product_name && item.quantity > 0);
}

function asQuoteStatus(value: string): QuotationStatus | null {
  return (QUOTATION_STATUSES as readonly string[]).includes(value)
    ? (value as QuotationStatus)
    : null;
}

async function loadCrmConfig(
  client: Awaited<ReturnType<typeof createSupabaseServerClient>>
): Promise<CrmConfig> {
  const { data } = await client
    .from("system_settings")
    .select("value")
    .eq("key", CRM_CONFIG_KEY)
    .maybeSingle();
  return parseCrmConfig(data?.value);
}

async function syncDealFromQuotation(
  client: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  dealId: string,
  status: QuotationStatus,
  total: number,
  config: CrmConfig
) {
  const patch: TablesUpdate<"deals"> = {
    expected_value: total,
    updated_at: new Date().toISOString(),
  };
  if (status === "WON" || status === "ACCEPTED") {
    const won = stageIdByKind(config, "won");
    if (won) patch.stage = won;
  } else if (status === "SENT") {
    const proposal = stageIdByKind(config, "proposal");
    if (proposal) patch.stage = proposal;
  }
  await client.from("deals").update(patch).eq("id", dealId);
}

export async function createDealAction(payload: {
  title: string;
  clientId?: string | null;
  expectedValue?: number;
  notes?: string;
}): Promise<ActionResult<{ id: string }>> {
  try {
    const { user } = await requirePermissionAction("can_manage_crm", { module: "crm" });
    const title = clampString(payload.title || "", 240);
    if (!title) return { success: false, error: (await serverT())("crm.errors.dealNameRequired") };

    const clientId = payload.clientId?.trim() || null;
    if (clientId && !isValidUuid(clientId)) {
      return { success: false, error: (await serverT())("crm.errors.validCustomer") };
    }

    const client = await createSupabaseServerClient();
    const config = await loadCrmConfig(client);
    const { data, error } = await client
      .from("deals")
      .insert([
        {
          title,
          client_id: clientId,
          expected_value: Math.max(0, Number(payload.expectedValue) || 0),
          notes: clampString(payload.notes || "", 2000) || null,
          assigned_to: user.id,
          stage: defaultDealStageId(config),
        },
      ])
      .select("id")
      .single();

    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true, data: { id: data.id as string } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("crm.pipeline.createFailed") };
  }
}

/**
 * Edits a deal's title, customer, expected value or notes (the new UI's deal form, prompt 17).
 * Same rules as creating one; only the fields passed are changed. The stage is changed through
 * updateDealStageAction.
 */
export async function updateDealAction(
  dealId: string,
  patch: { title?: string; clientId?: string | null; expectedValue?: number; notes?: string | null }
): Promise<ActionResult> {
  try {
    await requirePermissionAction("can_manage_crm", { module: "crm" });
    if (!isValidUuid(dealId)) return { success: false, error: (await serverT())("crm.errors.validDeal") };

    const update: TablesUpdate<"deals"> = {};
    if (patch.title !== undefined) {
      const title = clampString(patch.title || "", 240);
      if (!title) return { success: false, error: (await serverT())("crm.errors.dealNameRequired") };
      update.title = title;
    }
    if (patch.clientId !== undefined) {
      const clientId = patch.clientId?.trim() || null;
      if (clientId && !isValidUuid(clientId)) return { success: false, error: (await serverT())("crm.errors.validCustomer") };
      update.client_id = clientId;
    }
    if (patch.expectedValue !== undefined) update.expected_value = Math.max(0, Number(patch.expectedValue) || 0);
    if (patch.notes !== undefined) update.notes = clampString(patch.notes || "", 2000) || null;
    if (!Object.keys(update).length) return { success: true };
    update.updated_at = new Date().toISOString();

    const client = await createSupabaseServerClient();
    const { error } = await client.from("deals").update(update).eq("id", dealId);
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("crm.errors.dealNotUpdated") };
  }
}

export async function updateDealStageAction(
  dealId: string,
  stage: string
): Promise<ActionResult> {
  try {
    await requirePermissionAction("can_manage_crm", { module: "crm" });
    if (!isValidUuid(dealId)) return { success: false, error: (await serverT())("crm.errors.validDeal") };
    const client = await createSupabaseServerClient();
    const config = await loadCrmConfig(client);
    const nextStage = String(stage || "").trim().toUpperCase();
    if (!isKnownStageId(config, nextStage)) return { success: false, error: (await serverT())("crm.errors.invalidStage") };

    const { error } = await client
      .from("deals")
      .update({ stage: nextStage, updated_at: new Date().toISOString() })
      .eq("id", dealId);

    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("crm.errors.stageNotUpdated") };
  }
}

export async function saveQuotationAction(payload: {
  dealId: string;
  quotationId?: string | null;
  items: QuotationItem[];
  discount?: number;
  taxRate?: number;
  validUntil?: string | null;
  notes?: string;
  status?: QuotationStatus;
  /** CUR-6: the currency of the lines and the discount, and AZN per unit of it (MULTI_CURRENCY). */
  currency?: string;
  exchangeRate?: number;
}): Promise<ActionResult<{ id: string; quoteNumber: string }>> {
  try {
    const { user } = await requirePermissionAction("can_manage_crm", { module: "crm" });
    if (!isValidUuid(payload.dealId)) return { success: false, error: (await serverT())("crm.errors.validDeal") };

    const items = normalizeItems(payload.items);
    if (!items.length) return { success: false, error: (await serverT())("consignments.linesRequired") };

    const totals = calcQuotationTotals(items, Number(payload.discount) || 0, Number(payload.taxRate) || 0);
    const status = asQuoteStatus(payload.status || "DRAFT") || "DRAFT";
    const client = await createSupabaseServerClient();

    const config = await loadCrmConfig(client);

    // CUR-6: the lines are in the quotation's currency, the row's amounts in AZN at its rate. With the flag off
    // nothing is sent about a currency, but a quotation that has one keeps it.
    let currency = "AZN";
    let rate = 1;
    if (isMultiCurrencyEnabled()) {
      currency = isSystemCurrency(payload.currency) ? payload.currency : "AZN";
      rate = currency === "AZN" ? 1 : Number(payload.exchangeRate) || 0;
    } else if (payload.quotationId && isValidUuid(payload.quotationId)) {
      const { data: row } = await client.from("quotations").select("*").eq("id", payload.quotationId).maybeSingle();
      if (row && isSystemCurrency(row.currency)) {
        currency = row.currency;
        rate = Number(row.exchange_rate) || 0;
      }
    }
    if (!(rate > 0)) return { success: false, error: (await serverT())("currency.document.rateMissing") };
    const inAzn = quotationColumns(totals, currency, rate);
    const { total_amount, discount, tax, ...currencyColumns } = inAzn;
    const amounts = { total_amount, discount, tax, ...(isMultiCurrencyEnabled() || currency !== "AZN" ? currencyColumns : {}) };

    if (payload.quotationId) {
      if (!isValidUuid(payload.quotationId)) {
        return { success: false, error: (await serverT())("crm.errors.validQuote") };
      }
      const { data, error } = await client
        .from("quotations")
        .update({
          items_json: toJson(items),
          ...amounts,
          valid_until: payload.validUntil || null,
          notes: clampString(payload.notes || "", 2000) || null,
          status,
          updated_at: new Date().toISOString(),
        })
        .eq("id", payload.quotationId)
        .select("id, quote_number")
        .single();

      if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
      await syncDealFromQuotation(client, payload.dealId, status, total_amount, config);
      return {
        success: true,
        data: { id: data.id as string, quoteNumber: data.quote_number as string },
      };
    }

    const { data: numberRow, error: numberError } = await client.rpc("next_quotation_number");
    const quoteNumber =
      !numberError && typeof numberRow === "string" && numberRow
        ? numberRow
        : `${config.quote_prefix}${String(Math.floor(1000 + Math.random() * 9000)).padStart(4, "0")}`;

    const { data, error } = await client
      .from("quotations")
      .insert([
        {
          deal_id: payload.dealId,
          quote_number: quoteNumber,
          items_json: toJson(items),
          ...amounts,
          valid_until: payload.validUntil || null,
          notes: clampString(payload.notes || "", 2000) || null,
          status,
          created_by: user.id,
        },
      ])
      .select("id, quote_number")
      .single();

    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };

    await syncDealFromQuotation(client, payload.dealId, status, total_amount, config);

    return {
      success: true,
      data: { id: data.id as string, quoteNumber: data.quote_number as string },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("crm.engine.quoteFailed") };
  }
}

export async function convertQuotationToProductionAction(
  quotationId: string
): Promise<ActionResult<{ orderId: string; orderNo?: string }>> {
  try {
    await requirePermissionAction("can_manage_crm", { module: "crm" });
    const { profile } = await getServerAuthContext();
    if (!userHasPermission(profile, "can_manage_production")) {
      return { success: false, error: (await serverT())("crm.errors.productionPermissionRequired") };
    }
    if (!isValidUuid(quotationId)) return { success: false, error: (await serverT())("crm.errors.validQuote") };

    const client = await createSupabaseServerClient();
    const { data: quote, error: quoteError } = await client
      .from("quotations")
      .select("*, deals(id, title, client_id, production_order_id, customers(full_name, company_name))")
      .eq("id", quotationId)
      .maybeSingle();

    if (quoteError) return { success: false, error: mapRpcError(quoteError.message, await serverT()) };
    if (!quote) return { success: false, error: (await serverT())("crm.errors.quoteNotFound") };
    if (quote.production_order_id) {
      return { success: false, error: (await serverT())("crm.errors.quoteAlreadySent") };
    }

    const status = String(quote.status || "");
    if (!["WON", "ACCEPTED"].includes(status)) {
      return { success: false, error: (await serverT())("crm.errors.onlyWonQuotes") };
    }

    const deal = (quote.deals || {}) as Record<string, unknown>;
    const customer = (deal.customers || {}) as Record<string, unknown>;
    const items = normalizeItems(quote.items_json);
    const materials = items
      .filter((item) => item.product_id)
      .map((item) => ({
        product_id: item.product_id as string,
        quantity: item.quantity,
        // CUR-6: the cost is in the quotation's currency, the stock value in AZN.
        unit_cost: item.cost_price * (isSystemCurrency(quote.currency) && quote.currency !== "AZN" ? Number(quote.exchange_rate) || 1 : 1),
      }));

    const customerName =
      (customer.full_name as string) ||
      (customer.company_name as string) ||
      "";

    const created = await createProductionOrderAction({
      type: "Custom",
      custom_workflow: "in_house",
      production_model: "in_house_custom",
      project_name: clampString(String(deal.title || quote.quote_number || "CRM layihəsi"), 200),
      customer_id: typeof deal.client_id === "string" ? deal.client_id : null,
      customer_name: customerName || null,
      total_project_price: Number(quote.total_amount) || 0,
      notes: `CRM təklifi: ${quote.quote_number}`,
      project_scope: items.map((item) => `${item.product_name} × ${item.quantity}`).join("; "),
      materials,
    });

    if (!created.success || !created.data) {
      return { success: false, error: (!created.success && created.error) || (await serverT())("crm.errors.productionNotCreated") };
    }

    const orderId = created.data.id;
    const now = new Date().toISOString();
    await client
      .from("quotations")
      .update({ status: "CONVERTED", production_order_id: orderId, updated_at: now })
      .eq("id", quotationId);
    await client
      .from("deals")
      .update({
        stage: "WON",
        production_order_id: orderId,
        expected_value: Number(quote.total_amount) || 0,
        updated_at: now,
      })
      .eq("id", quote.deal_id);

    return { success: true, data: { orderId, orderNo: created.data.order_no } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return {
      success: false,
      error: err instanceof Error ? err.message : (await serverT())("crm.engine.convertFailed"),
    };
  }
}
