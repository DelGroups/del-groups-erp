import { formatDate as formatLocaleDate } from "@/lib/dates/localeDate";
import { supabase } from "@/lib/supabase";
import { FINANCIAL_REPORT_SELECT_ATTEMPTS } from "@/lib/finance/transactionQueries";
import { isRetryableSelectError } from "@/lib/supabase/schemaFallback";
import { checkCustomerArDiscrepancies } from "@/lib/finance/customerAr";
import {
  normalizePurchaseDocumentStatus,
  normalizeSalesDocumentStatus,
} from "@/lib/invoices/invoiceStatus";
import {
  getDateRangeBounds,
  getRecordDate,
  getTransactionDate,
  isDateInRange,
} from "@/lib/reports/dateRange";
import type {
  DashboardData,
  LowStockProduct,
  MonthlyTrendPoint,
  RecentActivityRow,
} from "@/types/database.types";
import {
  PROCUREMENT_CONFIG_KEY,
  parseProcurementConfig,
} from "@/lib/procurement/config";

function monthLabel(year: number, month: number): string {
  const d = new Date(year, month, 1);
  return formatLocaleDate("az-AZ", d, { month: "short", year: "numeric" });
}

async function fetchRecentTransactionsForDashboard() {
  for (const fields of FINANCIAL_REPORT_SELECT_ATTEMPTS) {
    const result = await supabase
      .from("transactions")
      .select(fields)
      .order("created_at", { ascending: false })
      .limit(100)
      .overrideTypes<Record<string, unknown>[], { merge: false }>();
    if (!result.error) return result.data || [];
    if (!isRetryableSelectError(result.error.message)) break;
  }

  const fallback = await supabase
    .from("transactions")
    .select("id, type, amount, category, notes, created_at")
    .order("created_at", { ascending: false })
    .limit(100)
    .overrideTypes<Record<string, unknown>[], { merge: false }>();
  return fallback.data || [];
}

const EMPTY = Promise.resolve({ data: [] as Record<string, unknown>[], error: null });

/**
 * The classic dashboard's data. `financials` (canViewFinancials, prompt 24b): without it the
 * money queries (sales, purchases, transactions, customer balances, the AR check) are not run
 * at all, so no amount reaches the browser; only the low-stock panel's products are read.
 */
export async function fetchDashboardData(options: { financials: boolean } = { financials: false }): Promise<DashboardData> {
  const monthRange = getDateRangeBounds("month");
  const now = new Date();
  const money = options.financials;

  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  const trendStart = `${sixMonthsAgo.getFullYear()}-${String(sixMonthsAgo.getMonth() + 1).padStart(2, "0")}-01`;

  const [salesRes, purchasesRes, transactions, trendTxRes, productsRes, customersRes, arCheck, procurementRes] =
    await Promise.all([
    money
      ? supabase
          .from("sales")
          .select("id, doc_no, doc_date, created_at, customer_name, total_amount, remaining_balance, status")
          .order("created_at", { ascending: false })
      : (EMPTY as never),
    money
      ? supabase
          .from("purchases")
          .select("id, invoice_number, doc_date, created_at, supplier_id, total_amount, debt_amount, status")
          .order("created_at", { ascending: false })
      : (EMPTY as never),
    money ? fetchRecentTransactionsForDashboard() : (Promise.resolve([]) as never),
    money
      ? supabase
          .from("transactions")
          .select("type, amount, created_at")
          .gte("created_at", `${trendStart}T00:00:00`)
      : (EMPTY as never),
    supabase
      .from("products")
      .select("id, code, name, stock, min_stock, min_stock_level, is_service, unit, category"),
    money ? supabase.from("customers").select("balance") : (EMPTY as never),
    money ? checkCustomerArDiscrepancies() : (Promise.resolve({ success: true, discrepancies: [] }) as never),
    supabase.from("system_settings").select("value").eq("key", PROCUREMENT_CONFIG_KEY).maybeSingle(),
  ]);

  // Cancelled (voided) and draft documents keep their rows for the audit trail
  // but must not count as revenue, receivables or payables.
  const sales = (salesRes.data || []).filter(
    (sale) => normalizeSalesDocumentStatus(sale.status) === "posted"
  );
  const purchases = (purchasesRes.data || []).filter(
    (purchase) => normalizePurchaseDocumentStatus(purchase.status) === "posted"
  );
  const trendTransactions = trendTxRes.data || [];
  const products = productsRes.data || [];
  const customers = customersRes.data || [];
  const procurementConfig = parseProcurementConfig(procurementRes.data?.value);

  let monthlyRevenue = 0;
  let salesOpenAr = 0;

  for (const sale of sales) {
    const date = getRecordDate(sale.doc_date, sale.created_at);
    if (isDateInRange(date, monthRange.startDate, monthRange.endDate)) {
      monthlyRevenue += Number(sale.total_amount) || 0;
    }
    salesOpenAr += Math.max(0, Number(sale.remaining_balance) || 0);
  }

  const customerDebts = customers.reduce(
    (sum, row) => sum + Math.max(0, Number(row.balance) || 0),
    0
  );

  let supplierDebts = 0;
  for (const purchase of purchases) {
    supplierDebts += Math.max(0, Number(purchase.debt_amount) || 0);
  }

  let monthlyExpenses = 0;
  for (const tx of trendTransactions) {
    const date = getTransactionDate(tx.created_at as string);
    if (!isDateInRange(date, monthRange.startDate, monthRange.endDate)) continue;
    if (tx.type === "Məxaric") {
      monthlyExpenses += Number(tx.amount) || 0;
    }
  }

  const netProfit = monthlyRevenue - monthlyExpenses;

  const lowStockAlerts: LowStockProduct[] = procurementConfig.critical_stock_notification
    ? products
        .filter((p) => {
          if (p.is_service) return false;
          const stock = Number(p.stock) || 0;
          const min = Number(p.min_stock_level ?? p.min_stock) || 0;
          return min > 0 && stock <= min;
        })
        .map((p) => ({
          id: p.id as string,
          code: (p.code as string) || "",
          name: (p.name as string) || "",
          stock: Number(p.stock) || 0,
          min_stock: Number(p.min_stock) || 0,
          unit: (p.unit as string) || "Ədəd",
          category: (p.category as string) || "",
        }))
        .sort((a, b) => a.stock - b.stock)
        .slice(0, 12)
    : [];

  const recentActivities: RecentActivityRow[] = [];

  for (const sale of sales.slice(0, 15)) {
    recentActivities.push({
      id: `sale-${sale.id}`,
      date: getRecordDate(sale.doc_date, sale.created_at) || sale.created_at?.slice(0, 10) || "",
      type: "Satış",
      reference: (sale.doc_no as string) || "-",
      party: (sale.customer_name as string) || "-",
      amount: Number(sale.total_amount) || 0,
      direction: "in",
    });
  }

  for (const purchase of purchases.slice(0, 15)) {
    recentActivities.push({
      id: `purchase-${purchase.id}`,
      date: getRecordDate(purchase.doc_date, purchase.created_at) || purchase.created_at?.slice(0, 10) || "",
      type: "Alış",
      reference: (purchase.invoice_number as string) || "-",
      party: "-",
      amount: Number(purchase.total_amount) || 0,
      direction: "out",
    });
  }

  for (const tx of transactions.slice(0, 20)) {
    const isIncome = tx.type === "Mədaxil";
    recentActivities.push({
      id: `tx-${tx.id}`,
      date: getTransactionDate(tx.created_at as string),
      type: isIncome ? "Mədaxil" : "Məxaric",
      reference: (tx.category as string) || "-",
      party: (tx.accounts as { name?: string } | null)?.name || "-",
      amount: Number(tx.amount) || 0,
      direction: isIncome ? "in" : "out",
    });
  }

  recentActivities.sort((a, b) => b.date.localeCompare(a.date));

  const monthlyTrend: MonthlyTrendPoint[] = [];

  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const start = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
    const endDate = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    const end = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, "0")}-${String(endDate.getDate()).padStart(2, "0")}`;

    let revenue = 0;
    for (const sale of sales) {
      const date = getRecordDate(sale.doc_date, sale.created_at);
      if (isDateInRange(date, start, end)) {
        revenue += Number(sale.total_amount) || 0;
      }
    }

    let expenses = 0;
    for (const tx of trendTransactions) {
      const date = getTransactionDate(tx.created_at as string);
      if (!isDateInRange(date, start, end)) continue;
      if (tx.type === "Məxaric") expenses += Number(tx.amount) || 0;
    }

    monthlyTrend.push({
      label: monthLabel(d.getFullYear(), d.getMonth()),
      revenue,
      expenses,
    });
  }

  return {
    kpis: {
      monthlyRevenue,
      monthlyExpenses,
      netProfit,
      customerDebts,
      supplierDebts,
      salesOpenAr,
    },
    lowStockAlerts,
    recentActivities: recentActivities.slice(0, 12),
    monthlyTrend,
    arDiscrepancies: arCheck.success ? arCheck.discrepancies || [] : [],
  };
}
