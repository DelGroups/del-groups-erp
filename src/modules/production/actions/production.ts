"use server";
import { serverT } from "@/i18n/server";
import { payableAccounts } from "@/lib/currency/rates";

import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { ActionAuthError, mapRpcError, requirePermissionAction, actionAuthError } from "@/lib/auth/serverActionAuth";
import { isValidUuid } from "@/lib/auth/validate";
import { isLotTrackingEnabled } from "@/lib/features/lotTracking";
import { userHasPermission } from "@/lib/auth/routePermissions";
import {
  filterAccountsByScope,
  filterWarehousesByScope,
  resolveEffectiveAccess,
} from "@/lib/auth/permissionMatrix";
import { fetchUserProfile } from "@/lib/auth/profile";
import { createSupabaseServerClient, getServerAuthContext } from "@/lib/supabaseServer";
import { POLYWOOD_INVENTORY_MODE, POLYWOOD_WAREHOUSE_TYPE } from "@/lib/polywood/constants";
import { defaultContractTermsAz } from "../lib/constants";
import { PRODUCT_NAME } from "@/lib/brand";
import { companyDisplayName } from "@/lib/company/profile";
import { getServerCompanyProfile } from "@/lib/company/server";
import {
  buildSyntheticProductionContract,
  withPrintableProductionContract,
} from "../lib/contracts";
import {
  buildContractMappingSourceFromOrder,
  buildContractPayloadFromOrder,
  contractSelectColumns,
  formatContractDateYmd,
  isProductionContractSchemaColumnError,
  isProductionContractSelectColumn,
  persistSanitizedContractRow,
  resolveContractAdvancePayment,
  resolveContractCustomerId,
  resolveContractCustomerName,
  resolveContractDate,
  resolveContractDeliveryDate,
  resolveContractContent,
  resolveContractNumber,
  resolveContractProjectName,
  resolveContractProjectScope,
  resolveContractRemainingBalance,
  resolveContractTotalAmount,
  selectProductionContractRow,
} from "../lib/contractInsert";
import {
  allocateProductionMaterialPolywood,
} from "../lib/inventory";
import { completeProductionDelivery } from "../lib/delivery";
import { recordProductionAdvancePayment, productionAdvanceIdempotencyKey } from "../lib/advancePayment";
import {
  DEFAULT_CONTRACTOR_COMMISSION,
  pickText,
  remainingBalanceFromOrder,
  PRODUCTION_STATUS_DEFAULT,
  PRODUCTION_STATUS_NEXT,
  normalizeProductionType,
  toProductionStatusDbKey,
  type CustomWorkflow,
  type ProductionBom,
  type ProductionBomItem,
  type ProductionContract,
  type ProductionContractor,
  type ProductionExpense,
  type ProductionMaterial,
  type ProductionOrder,
  type ProductionOrderType,
  type ProductionOutsourcing,
  type ProductionStatus,
  type PurchaseRequest,
  type PurchaseRequestStatus,
} from "../lib/types";
import {
  legacyFromProductionModel,
  normalizeProductionModel,
  productionModelFromLegacy,
  productionModelToCreationType,
  type ProductionCreationType,
  type ProductionModel,
} from "../lib/models";
import {
  isMissingTableError,
  missingColumnFromError,
  missingTableFromError,
  mutateOmittingMissingColumns,
  omitEmptyOptionalText,
  PRODUCTION_ORDER_CORE_COLUMNS,
  PRODUCTION_ORDER_OPTIONAL_COLUMNS,
  selectProductionOrders,
} from "../lib/safeQuery";
import { insertProductionOrders, normalizeStatus, normalizeType, updateProductionOrders } from "../lib/ordersClient";
import {
  buildStrictMaterialInsertPayload,
  insertSanitizedMaterialRow,
  sanitizeAddProductionMaterialInput,
  sanitizeMaterialPayload,
  type AddProductionMaterialInput,
} from "../lib/materialInsert";
import {
  computeMaterialWorkflow,
} from "../lib/orderStock";
import { resolveProductionProduct } from "../lib/resolveProductId";
import {
  getWarehouseProductAvailableStock,
} from "../lib/warehouseStock";
import {
  fetchPolywoodWarehouseCatalog,
  fetchStandardWarehouseCatalog,
  type WarehouseCatalogItem,
} from "../lib/warehouseProductCatalog";
import { generatePurchaseInvoiceNumber } from "@/lib/purchases/helpers";
import {
  buildProductionOutsourcingInsertPayload,
  EXPENSE_SELECT_FIELD_ATTEMPTS,
  formatProductionDbError,
  insertProductionExpenseRow,
  insertProductionExpenseRowWithCategoryFallback,
  PRODUCTION_MATERIAL_LIVE_COLUMNS,
  productionSchemaColumnFromError,
  selectProductionExpensesForOrders,
  selectProductionExpensesWithFallback,
  selectProductionMaterialsWithFallback,
} from "../lib/payloads";
import {
  buildProductionExpenseNotes,
  fetchActiveExpenseCategories,
  fetchProductionPartyOptions,
  parseProductionExpenseNotes,
  parseProductionPartyRef,
  resolveExpenseCategoryName,
  resolveProductionExpenseCategoryStorage,
  type ExpenseCategoryOption,
  type ProductionPartyOption,
} from "../lib/expenseSupport";

/**
 * Gives an issued material back to the warehouse it came from (fix F3): the database resolves
 * the material / raw-material / order warehouse as the issue did, and writes a stock movement.
 */
async function returnIssuedMaterialStock(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  materialId: string
): Promise<{ ok: boolean; error?: string }> {
  // Newer than the generated Database types.
  const rpc = admin.rpc as unknown as (
    fn: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ error: { message: string } | null }>;
  const { error } = await rpc.call(admin, "return_production_material_stock", { p_material_id: materialId });
  return error ? { ok: false, error: error.message } : { ok: true };
}
import { recordStockMovement } from "@/lib/inventory/stockMovements";
import type { Customer, Employee, Product, Supplier, Warehouse } from "@/types/database.types";
import { normalizeEmployee } from "@/types/database.types";
import { assertModulesEnabled } from "@/lib/modules/server";

export type ProductionActionResult<T = void> =
  | { success: true; data?: T }
  | { success: false; error: string };

function isMissingRelation(error?: { message?: string; code?: string } | null): boolean {
  const message = error?.message || "";
  return (
    error?.code === "PGRST205" ||
    Boolean(missingTableFromError(error)) ||
    /schema cache|Could not find the table|does not exist/i.test(message)
  );
}

function isProductionContractsTableError(error?: { message?: string; code?: string } | null): boolean {
  return (
    isMissingTableError(error, "production_contracts") ||
    /production_contracts/i.test(error?.message || "")
  );
}

async function selectProductionContractForOrder(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  orderId: string
): Promise<ProductionContract | null> {
  const { data, error } = await selectProductionContractRow(admin, orderId, await serverT());
  if (error && !isProductionContractsTableError({ message: error })) return null;
  return data ? mapContract(data) : null;
}

/** "Material çıxışı: …" error; the prefix is added once. */
async function materialIssueError(error: string | null | undefined): Promise<string> {
  const t = await serverT();
  if (error?.startsWith(t("production.errors.materialIssuePrefix"))) return error;
  return t("production.errors.materialIssue", { error: error || t("production.errors.genericError") });
}

async function requireProductionIssuePermission() {
  const { user, profile } = await getServerAuthContext();
  if (!user) throw await actionAuthError("auth_required");
  if (profile?.is_active === false) {
    throw await actionAuthError("account_inactive");
  }
  if (
    userHasPermission(profile, "can_manage_production") ||
    userHasPermission(profile, "can_writeoff_inventory") ||
    userHasPermission(profile, "can_manage_warehouses")
  ) {
    await assertModulesEnabled("production");
    return { user, profile };
  }
  throw await actionAuthError("forbidden");
}

function actorName(profile: { full_name?: string | null; email?: string | null } | null | undefined): string | null {
  return profile?.full_name?.trim() || profile?.email || null;
}

function createDocNo(prefix: string): string {
  return `${prefix}-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}


const OUTSOURCING_FIELD_NAMES = [
  "id",
  "production_order_id",
  "supplier_id",
  "supplier_name",
  "material_description",
  "description",
  "sqm_quantity",
  "price_per_sqm",
  "total_cost",
  "notes",
] as const;
/** Writable PostgREST columns only — `total_cost` is DB-generated/read-only. */
const OUTSOURCING_INSERT_COLUMNS = [
  "production_order_id",
  "supplier_id",
  "supplier_name",
  "material_description",
  "description",
  "notes",
  "sqm_quantity",
  "price_per_sqm",
] as const;
const OUTSOURCING_OPTIONAL_INSERT_COLUMNS = new Set([
  "supplier_id",
  "supplier_name",
  "material_description",
  "description",
  "notes",
]);
// production_contractors has no contractor_id or notes column: the supplier link lives on
// production_orders.subcontractor_id. Selecting them made the whole query fail, so orders
// showed no contractor at all.
const CONTRACTOR_FIELDS =
  "id,production_order_id,contractor_name,commission_percentage,calculated_fee";
const EXPENSE_FIELDS = EXPENSE_SELECT_FIELD_ATTEMPTS[0];
const BOM_FIELDS = "id,finished_product_id,name,notes";
const BOM_ITEM_FIELDS =
  "id,bom_id,product_id,product_code,product_name,warehouse_id,warehouse_name,quantity,unit,unit_cost";

function asOrder(row: Record<string, unknown>, extras?: Partial<ProductionOrder>): ProductionOrder {
  const type = normalizeProductionType(row.type);
  const customWorkflow = (row.custom_workflow as CustomWorkflow) || null;
  const productionModel = row.production_model
    ? normalizeProductionModel(row.production_model)
    : productionModelFromLegacy(type, customWorkflow);
  return {
    id: String(row.id),
    order_no: String(row.order_no || ""),
    production_model: productionModel,
    type,
    custom_workflow: customWorkflow,
    status: toProductionStatusDbKey(row.status),
    project_name: String(row.project_name || ""),
    customer_id: (row.customer_id as string) || null,
    customer_name: (row.customer_name as string) || null,
    ousta_id: (row.ousta_id as string) || null,
    subcontractor_id: (row.subcontractor_id as string) || null,
    contractor_id: (row.contractor_id as string) || (row.subcontractor_id as string) || null,
    production_type: (row.production_type as string) || null,
    subcontractor_fee_percent: num(row.subcontractor_fee_percent) || DEFAULT_CONTRACTOR_COMMISSION,
    subcontractor_fee_amount: num(row.subcontractor_fee_amount),
    finished_product_id: (row.finished_product_id as string) || null,
    finished_product_name: (row.finished_product_name as string) || null,
    custom_product_id: (row.custom_product_id as string) || null,
    quantity: num(row.quantity) || 1,
    warehouse_id: (row.warehouse_id as string) || null,
    warehouse_name: (row.warehouse_name as string) || null,
    raw_material_warehouse_id: (row.raw_material_warehouse_id as string) || null,
    furniture_warehouse_id: (row.furniture_warehouse_id as string) || null,
    total_project_price: num(row.total_project_price),
    installation_fee: num(row.installation_fee),
    advance_payment: num(row.advance_payment),
    advance_account_id: (row.advance_account_id as string) || null,
    advance_posted_at: (row.advance_posted_at as string) || null,
    advance_transaction_id: (row.advance_transaction_id as string) || null,
    remaining_balance: remainingBalanceFromOrder({
      total_project_price: num(row.total_project_price),
      installation_fee: num(row.installation_fee),
      advance_payment: num(row.advance_payment),
    }),
    expected_delivery_date: (row.expected_delivery_date as string) || null,
    project_scope: pickText(row, "project_scope"),
    terms: pickText(row, "terms", "terms_and_conditions"),
    notes: pickText(row, "notes"),
    materials_allocated: Boolean(row.materials_allocated),
    finished_goods_posted: Boolean(row.finished_goods_posted),
    sale_id: (row.sale_id as string) || null,
    delivered_at: (row.delivered_at as string) || null,
    shipping_date: (row.shipping_date as string) || null,
    installation_start_date: (row.installation_start_date as string) || null,
    installer_id: (row.installer_id as string) || null,
    shipping_cost: num(row.shipping_cost),
    installation_cost: num(row.installation_cost),
    shipping_paid_by_customer: row.shipping_paid_by_customer === true,
    installation_paid_by_customer: row.installation_paid_by_customer === true,
    installation_address: pickText(row, "installation_address"),
    installation_floor: pickText(row, "installation_floor"),
    has_elevator: row.has_elevator === null || row.has_elevator === undefined ? null : row.has_elevator === true,
    installation_difficulty_notes: pickText(row, "installation_difficulty_notes"),
    created_at: (row.created_at as string) || null,
    materials: extras?.materials || [],
    outsourcing: extras?.outsourcing || [],
    contractors: extras?.contractors || [],
    expenses: extras?.expenses || [],
    contract: extras?.contract || null,
  };
}

function mapMaterial(row: Record<string, unknown>): ProductionMaterial {
  const quantity = num(row.quantity);
  const unitCost = num(row.unit_cost ?? row.unit_price);
  const lineCost = num(row.line_cost ?? row.total_price ?? quantity * unitCost);
  return {
    id: String(row.id),
    production_order_id: String(row.production_order_id),
    product_id: (row.product_id as string) || null,
    product_code: null,
    product_name: "",
    warehouse_id: (row.warehouse_id as string) || null,
    warehouse_name: (row.warehouse_name as string) || null,
    quantity,
    unit: (row.unit as string) || "Ədəd",
    unit_cost: unitCost,
    line_cost: lineCost,
    inventory_mode: "standard",
    polywood_sale_mode: null,
    polywood_length_m: row.polywood_length_m == null ? null : num(row.polywood_length_m),
    stage_no: Math.max(1, Math.round(num(row.stage_no) || 1)),
    stage_label: (row.stage_label as string) || null,
    notes: (row.notes as string) || null,
    issued: Boolean(row.issued),
    issued_at: (row.issued_at as string) || null,
    created_by_name: (row.created_by_name as string) || null,
  };
}

type MaterialInsertInput = {
  production_order_id: string;
  product_id: string;
  product_code?: string | null;
  product_name: string;
  warehouse_id?: string | null;
  warehouse_name?: string | null;
  quantity: number;
  unit: string;
  unit_cost: number;
  polywood_sale_mode?: ProductionMaterial["polywood_sale_mode"] | null;
  stage_no: number;
  stage_label?: string | null;
  notes?: string | null;
  issued?: boolean;
  created_by?: string | null;
  created_by_name?: string | null;
};

function materialSchemaColumnFromError(error?: { message?: string; code?: string } | null): string | null {
  return productionSchemaColumnFromError(error) || outsourcingInsertColumnFromError(error);
}

/** Join product/warehouse metadata — never read product_code or product_name from production_materials. */
async function enrichMaterialRows(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  materials: ProductionMaterial[]
): Promise<ProductionMaterial[]> {
  if (!materials.length) return materials;

  const productIds = [...new Set(materials.map((material) => material.product_id).filter(Boolean))] as string[];
  const warehouseIds = [...new Set(materials.map((material) => material.warehouse_id).filter(Boolean))] as string[];

  const [productsRes, warehousesRes] = await Promise.all([
    productIds.length
      ? admin.from("products").select("id,code,name,unit,inventory_mode").in("id", productIds)
      : Promise.resolve({ data: [] as Product[] }),
    warehouseIds.length
      ? admin.from("warehouses").select("id,name").in("id", warehouseIds)
      : Promise.resolve({ data: [] as Warehouse[] }),
  ]);

  const productsById = new Map(((productsRes.data || []) as Product[]).map((product) => [product.id, product]));
  const warehousesById = new Map(
    ((warehousesRes.data || []) as Warehouse[]).map((warehouse) => [warehouse.id, warehouse])
  );

  return materials.map((material) => {
    const product = material.product_id ? productsById.get(material.product_id) : undefined;
    const warehouse = material.warehouse_id ? warehousesById.get(material.warehouse_id) : undefined;
    const isPolywood = product?.inventory_mode === POLYWOOD_INVENTORY_MODE;

    return {
      ...material,
      product_code: material.product_code || product?.code || null,
      product_name: material.product_name || product?.name || "",
      unit: material.unit || product?.unit || "Ədəd",
      warehouse_name: material.warehouse_name || warehouse?.name || null,
      inventory_mode: isPolywood ? POLYWOOD_INVENTORY_MODE : "standard",
      polywood_sale_mode: isPolywood ? material.polywood_sale_mode || "linear_m" : null,
    };
  });
}

async function selectMaterialRowById(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  materialId: string
): Promise<ProductionMaterial | null> {
  const result = await selectProductionMaterialsWithFallback<Record<string, unknown>>(async (columns) => {
    const { data, error } = await admin
      .from("production_materials")
      .select(columns)
      .eq("id", materialId)
      .maybeSingle();
    return { data: (data as Record<string, unknown> | null) ?? null, error };
  });
  if (!result.data) return null;
  const [material] = await enrichMaterialRows(admin, [
    mapMaterial(result.data as Record<string, unknown>),
  ]);
  return material || null;
}

async function selectMaterialsForOrder(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  options: {
    orderId: string;
    stageNo?: number;
    issued?: boolean;
    ids?: string[];
    orderCreatedAt?: boolean;
  }
): Promise<ProductionMaterial[]> {
  const result = await selectProductionMaterialsWithFallback<Record<string, unknown>[]>(async (columns) => {
    let query = admin
      .from("production_materials")
      .select(columns)
      .eq("production_order_id", options.orderId);
    if (options.orderCreatedAt && columns.split(",").includes("created_at")) {
      query = query.order("created_at");
    } else {
      query = query.order("id");
    }
    const { data, error } = await query;
    return { data: (data as Record<string, unknown>[] | null) ?? null, error };
  });
  if (!result.data?.length) return [];

  let materials = (result.data as Record<string, unknown>[]).map(mapMaterial);
  if (options.stageNo != null) {
    materials = materials.filter((material) => material.stage_no === options.stageNo);
  }
  if (options.issued != null) {
    materials = materials.filter((material) => material.issued === options.issued);
  }
  if (options.ids?.length) {
    materials = materials.filter((material) => options.ids!.includes(material.id));
  }
  return enrichMaterialRows(admin, materials);
}

async function insertMaterialRow(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  input: MaterialInsertInput
): Promise<{ error: string | null; material: ProductionMaterial | null }> {
  const item = buildStrictMaterialInsertPayload({
    production_order_id: input.production_order_id,
    product_id: input.product_id,
    warehouse_id: input.warehouse_id ?? null,
    quantity: input.quantity,
    unit: input.unit || null,
    unit_cost: input.unit_cost,
    notes: input.notes ?? null,
  });
  const safePayload = sanitizeMaterialPayload(item);
  const { data: inserted, error: insertError } = await insertSanitizedMaterialRow(admin, item, await serverT());

  if (insertError || !inserted) {
    return { error: formatProductionDbError(insertError || (await serverT())("production.errors.materialNotAdded"), await serverT()), material: null };
  }

  const materialId = String(inserted.id);
  const quantity = num(safePayload.quantity);
  const unitCost = num(safePayload.unit_price);

  return {
    error: null,
    material: {
      id: materialId,
      production_order_id: input.production_order_id,
      product_id: input.product_id,
      product_code: input.product_code ?? null,
      product_name: input.product_name,
      warehouse_id: input.warehouse_id ?? null,
      warehouse_name: input.warehouse_name ?? null,
      quantity,
      unit: safePayload.unit || input.unit || "Ədəd",
      unit_cost: unitCost,
      line_cost: quantity * unitCost,
      inventory_mode: input.polywood_sale_mode ? POLYWOOD_INVENTORY_MODE : "standard",
      polywood_sale_mode: input.polywood_sale_mode ?? null,
      polywood_length_m: null,
      stage_no: input.stage_no,
      stage_label: input.stage_label ?? null,
      notes: input.notes ?? null,
      issued: Boolean(input.issued),
      issued_at: null,
      created_by_name: input.created_by_name ?? null,
    },
  };
}

async function insertMaterialRows(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  rows: MaterialInsertInput[]
): Promise<string | null> {
  for (const row of rows) {
    const result = await insertMaterialRow(admin, row);
    if (result.error) return result.error;
  }
  return null;
}

async function updateMaterialOmittingMissingColumns(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  materialId: string,
  patch: Record<string, unknown>
): Promise<{ ok: boolean; error?: string }> {
  const payload: Record<string, unknown> = {};
  if (patch.issued !== undefined) payload.issued = patch.issued;
  if (patch.issued_at !== undefined) payload.issued_at = patch.issued_at;
  if (patch.polywood_length_m !== undefined) payload.polywood_length_m = patch.polywood_length_m;
  if (patch.polywood_cut_details !== undefined) payload.polywood_cut_details = patch.polywood_cut_details;
  if (patch.quantity !== undefined) payload.quantity = patch.quantity;
  if (patch.unit_price !== undefined) payload.unit_price = patch.unit_price;
  if (patch.total_price !== undefined) payload.total_price = patch.total_price;
  if (patch.unit_cost !== undefined) payload.unit_cost = patch.unit_cost;
  if (patch.line_cost !== undefined) payload.line_cost = patch.line_cost;
  if (patch.lots !== undefined) payload.lots = patch.lots;

  for (let attempt = 0; attempt < 8; attempt++) {
    const { error } = await admin.from("production_materials").update(payload as never).eq("id", materialId);
    if (!error) return { ok: true };
    const blocked = materialSchemaColumnFromError(error);
    if (!blocked || !(blocked in payload)) return { ok: false, error: error.message };
    delete payload[blocked];
  }
  return { ok: false, error: "production_materials schema mismatch" };
}

function mapExpense(row: Record<string, unknown>): ProductionExpense {
  const parsedNotes = parseProductionExpenseNotes(row.notes as string | null | undefined);
  const description = String(row.description || row.title || parsedNotes.description || "");
  const category = String(row.category || "other");
  const financeExpenseId =
    (row.finance_expense_id as string) ||
    (row.finance_transaction_id as string) ||
    null;

  return {
    id: String(row.id),
    production_order_id: String(row.production_order_id),
    category,
    description,
    amount: num(row.amount),
    expense_date: String(row.expense_date || row.created_at || "").slice(0, 10),
    account_id: (row.account_id as string) || null,
    account_name: (row.account_name as string) || null,
    finance_expense_id: financeExpenseId,
    notes: (row.notes as string) || null,
    created_by_name: (row.created_by_name as string) || null,
    created_at: (row.created_at as string) || null,
  };
}

function mapOutsourcing(row: Record<string, unknown>): ProductionOutsourcing {
  const description = String(row.material_description || row.description || "");
  const sqm = num(row.sqm_quantity);
  const price = num(row.price_per_sqm);
  return {
    id: String(row.id),
    production_order_id: String(row.production_order_id),
    supplier_id: (row.supplier_id as string) || null,
    supplier_name: (row.supplier_name as string) || null,
    material_description: description,
    sqm_quantity: sqm,
    price_per_sqm: price,
    total_cost: num(row.total_cost) || sqm * price,
    notes: (row.notes as string) || (row.description as string) || null,
  };
}

type OutsourcingInsertInput = {
  production_order_id: string;
  supplier_id?: string | null;
  supplier_name?: string | null;
  material_description: string;
  sqm_quantity: number;
  price_per_sqm: number;
  notes?: string | null;
};

/** Keep only known writable columns; omit undefined and empty optional values. */
function pickOutsourcingInsertPayload(row: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const key of OUTSOURCING_INSERT_COLUMNS) {
    if (!(key in row)) continue;
    const value = row[key];
    if (value === undefined) continue;
    if (OUTSOURCING_OPTIONAL_INSERT_COLUMNS.has(key) && (value === null || value === "")) continue;
    next[key] = value;
  }
  return next;
}

function outsourcingInsertColumnFromError(error?: { message?: string; code?: string } | null): string | null {
  const missing = missingColumnFromError(error);
  if (missing) return missing;
  const message = error?.message || "";
  const generated = message.match(/cannot insert a non-DEFAULT value into column '([^']+)'/i);
  if (generated?.[1]) return generated[1];
  return null;
}

/** Canonical Xarici kəsim row: mirrors text across description/notes for legacy schemas. */
function buildOutsourcingInsertPayload(input: OutsourcingInsertInput): Record<string, unknown> {
  return buildProductionOutsourcingInsertPayload({
    production_order_id: input.production_order_id,
    supplier_id: input.supplier_id,
    supplier_name: input.supplier_name,
    material_description: input.material_description,
    notes: input.notes,
    sqm_quantity: input.sqm_quantity,
    price_per_sqm: input.price_per_sqm,
  });
}

async function selectOutsourcingRows(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  options: { orderId?: string; orderIds?: string[]; limit?: number; orderCreatedAt?: boolean }
) {
  let columns: string[] = [...OUTSOURCING_FIELD_NAMES];
  for (let attempt = 0; attempt < 3; attempt++) {
    let query = admin.from("production_outsourcing").select(columns.join(","));
    if (options.orderId) query = query.eq("production_order_id", options.orderId);
    if (options.orderIds?.length) query = query.in("production_order_id", options.orderIds);
    if (options.orderCreatedAt) query = query.order("created_at");
    if (options.limit) query = query.limit(options.limit);
    const result = await query;
    if (!result.error) return result;
    const missing = missingColumnFromError(result.error);
    if (!missing || !columns.includes(missing)) return result;
    columns = columns.filter((column) => column !== missing);
  }
  return { data: null, error: { message: "production_outsourcing schema mismatch" } };
}

async function insertOutsourcingRows(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  rows: OutsourcingInsertInput[]
): Promise<{ error: string | null; rows: ProductionOutsourcing[] }> {
  let payload = rows.map((row) => buildOutsourcingInsertPayload(row));
  let selectColumns = [...OUTSOURCING_FIELD_NAMES];

  for (let attempt = 0; attempt < 8; attempt++) {
    const cleaned = payload.map((row) => pickOutsourcingInsertPayload(row));
    const select = selectColumns.join(",");
    const { data, error } = await admin
      .from("production_outsourcing")
      .insert(cleaned as never)
      .select(select);
    if (!error) {
      return {
        error: null,
        rows: ((data || []) as unknown as Record<string, unknown>[]).map(mapOutsourcing),
      };
    }
    const blocked = outsourcingInsertColumnFromError(error);
    if (!blocked || !payload.some((row) => blocked in row)) return { error: error.message, rows: [] };
    payload = payload.map((row) => {
      const next = { ...row };
      delete next[blocked];
      return pickOutsourcingInsertPayload(next);
    });
    if (selectColumns.includes(blocked as (typeof OUTSOURCING_FIELD_NAMES)[number])) {
      selectColumns = selectColumns.filter((column) => column !== blocked);
    }
  }
  return { error: "production_outsourcing schema mismatch", rows: [] };
}

function mapContractor(row: Record<string, unknown>): ProductionContractor {
  return {
    id: String(row.id),
    production_order_id: String(row.production_order_id),
    contractor_id: (row.contractor_id as string) || null,
    contractor_name: String(row.contractor_name || ""),
    commission_percentage: num(row.commission_percentage) || DEFAULT_CONTRACTOR_COMMISSION,
    calculated_fee: num(row.calculated_fee),
    notes: (row.notes as string) || null,
  };
}

function mapContract(row: Record<string, unknown>): ProductionContract {
  const advance = resolveContractAdvancePayment(row);
  const totalFromAmount = resolveContractTotalAmount(row);
  return {
    id: String(row.id),
    production_order_id: String(row.production_order_id),
    contract_no: resolveContractNumber(row) || "",
    contract_date: resolveContractDate(row),
    customer_id: resolveContractCustomerId(row),
    customer_name: resolveContractCustomerName(row),
    project_name: resolveContractProjectName(row) || (row.project_name as string) || null,
    project_scope: resolveContractProjectScope(row) || pickText(row, "project_scope", "content"),
    expected_delivery_date: resolveContractDeliveryDate(row) || (row.expected_delivery_date as string) || null,
    total_project_price: num(row.total_project_price) || totalFromAmount,
    installation_fee: num(row.installation_fee),
    advance_payment: advance,
    remaining_balance: num(row.remaining_balance) || resolveContractRemainingBalance(row),
    terms: pickText(row, "terms", "content", "terms_and_conditions"),
    notes: pickText(row, "notes"),
  };
}

function mapBomItem(row: Record<string, unknown>): ProductionBomItem {
  return {
    id: String(row.id),
    bom_id: String(row.bom_id),
    product_id: String(row.product_id),
    product_code: (row.product_code as string) || null,
    product_name: String(row.product_name || ""),
    warehouse_id: (row.warehouse_id as string) || null,
    warehouse_name: (row.warehouse_name as string) || null,
    quantity: num(row.quantity),
    unit: (row.unit as string) || "Ədəd",
    unit_cost: num(row.unit_cost),
  };
}

function bundleExtrasFromRow(row: Record<string, unknown>, expensesMissing = false) {
  const materials = Array.isArray(row.production_materials)
    ? (row.production_materials as Record<string, unknown>[])
    : [];
  const outsourcing = Array.isArray(row.production_outsourcing)
    ? (row.production_outsourcing as Record<string, unknown>[])
    : [];
  const contractors = Array.isArray(row.production_contractors)
    ? (row.production_contractors as Record<string, unknown>[])
    : [];
  const expenseRows = Array.isArray(row.production_expenses)
    ? (row.production_expenses as Record<string, unknown>[])
    : [];
  const contractRaw = row.production_contracts;
  const contractRow = Array.isArray(contractRaw)
    ? (contractRaw[0] as Record<string, unknown> | undefined)
    : (contractRaw as Record<string, unknown> | null | undefined);

  return {
    materials: materials.map(mapMaterial),
    outsourcing: outsourcing.map(mapOutsourcing),
    contractors: contractors.map(mapContractor),
    expenses: expensesMissing ? [] : expenseRows.map(mapExpense),
    contract: contractRow ? mapContract(contractRow) : null,
  };
}

function orderRowWithoutRelations(row: Record<string, unknown>): Record<string, unknown> {
  const next = { ...row };
  delete next.production_materials;
  delete next.production_outsourcing;
  delete next.production_contractors;
  delete next.production_expenses;
  delete next.production_contracts;
  return next;
}

async function loadOrderBundleRelational(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  id: string
): Promise<ProductionOrder | null> {
  const dropped = new Set<string>();
  const droppedRelations = new Set<string>();
  const droppedContractColumns = new Set<string>();

  for (let attempt = 0; attempt < 8; attempt++) {
    const orderSelect = [...PRODUCTION_ORDER_CORE_COLUMNS, ...PRODUCTION_ORDER_OPTIONAL_COLUMNS]
      .filter((column) => !dropped.has(column))
      .join(",");
    const outsourcingSelect = OUTSOURCING_FIELD_NAMES.filter((column) => !dropped.has(column)).join(",");
    const materialSelect = PRODUCTION_MATERIAL_LIVE_COLUMNS.join(",");
    const relationParts = [
      `production_materials(${materialSelect})`,
      `production_outsourcing(${outsourcingSelect})`,
      `production_contractors(${CONTRACTOR_FIELDS})`,
    ];
    if (!droppedRelations.has("production_expenses")) {
      relationParts.splice(3, 0, `production_expenses(${EXPENSE_FIELDS})`);
    }
    if (!droppedRelations.has("production_contracts")) {
      relationParts.push(`production_contracts(${contractSelectColumns(droppedContractColumns)})`);
    }
    const select = [orderSelect, ...relationParts].join(",");

    const { data, error } = await admin.from("production_orders").select(select).eq("id", id).maybeSingle();
    if (!error && data) {
      const row = data as unknown as Record<string, unknown>;
      const extras = bundleExtrasFromRow(row, droppedRelations.has("production_expenses"));
      extras.materials = await enrichMaterialRows(admin, extras.materials);
      return asOrder(orderRowWithoutRelations(row), extras);
    }

    const missingTable = missingTableFromError(error);
    if (missingTable === "production_contracts") {
      droppedRelations.add("production_contracts");
      continue;
    }
    if (missingTable === "production_expenses") {
      droppedRelations.add("production_expenses");
      continue;
    }

    const missing = missingColumnFromError(error);
    if (missing && isProductionContractSelectColumn(missing)) {
      droppedContractColumns.add(missing);
      continue;
    }
    if (missing === "production_expenses" || isMissingRelation(error)) {
      droppedRelations.add("production_expenses");
      continue;
    }
    if (!missing || dropped.has(missing)) break;
    dropped.add(missing);
  }

  return null;
}

async function loadOrderBundleParallel(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  id: string
): Promise<ProductionOrder | null> {
  const { data: order, error } = await selectProductionOrders(admin, { id, maybeSingle: true });
  if (error || !order) return null;

  const [materialsRes, outsourcingRes, contractorsRes, expensesRes, contract] = await Promise.all([
    selectMaterialsForOrder(admin, { orderId: id, orderCreatedAt: true }),
    selectOutsourcingRows(admin, { orderId: id, orderCreatedAt: true }),
    admin.from("production_contractors").select(CONTRACTOR_FIELDS).eq("production_order_id", id).order("created_at"),
    selectProductionExpensesWithFallback(admin, id),
    selectProductionContractForOrder(admin, id),
  ]);

  return asOrder(order as Record<string, unknown>, {
    materials: materialsRes,
    outsourcing: ((outsourcingRes.data || []) as unknown as Record<string, unknown>[]).map(mapOutsourcing),
    contractors: ((contractorsRes.data || []) as Record<string, unknown>[]).map(mapContractor),
    expenses: expensesRes.error ? [] : expensesRes.data.map(mapExpense),
    contract,
  });
}

async function loadOrderBundle(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  id: string
): Promise<ProductionOrder | null> {
  const relational = await loadOrderBundleRelational(admin, id);
  if (relational) return relational;
  return loadOrderBundleParallel(admin, id);
}

async function loadProductionOrderHeader(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  id: string
): Promise<ProductionOrder | null> {
  const { data, error } = await selectProductionOrders(admin, { id, maybeSingle: true });
  if (error || !data) return null;
  return asOrder(data as Record<string, unknown>);
}

function orderCollectionDelta(
  header: ProductionOrder,
  patch: Partial<
    Pick<
      ProductionOrder,
      | "materials"
      | "outsourcing"
      | "expenses"
      | "contractors"
      | "contract"
      | "status"
      | "materials_allocated"
      | "finished_goods_posted"
    >
  >
): ProductionOrder {
  return {
    ...header,
    materials: patch.materials ?? [],
    outsourcing: patch.outsourcing ?? [],
    expenses: patch.expenses ?? [],
    contractors: patch.contractors ?? [],
    contract: patch.contract ?? null,
    status: patch.status ?? header.status,
    materials_allocated: patch.materials_allocated ?? header.materials_allocated,
    finished_goods_posted: patch.finished_goods_posted ?? header.finished_goods_posted,
  };
}

async function recastContractorFee(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  orderId: string,
  totalProjectPrice: number
) {
  const fee = (num(totalProjectPrice) * DEFAULT_CONTRACTOR_COMMISSION) / 100;
  await admin
    .from("production_contractors")
    .update({
      commission_percentage: DEFAULT_CONTRACTOR_COMMISSION,
      calculated_fee: fee,
    })
    .eq("production_order_id", orderId);
}

export type { ExpenseCategoryOption, ProductionPartyOption } from "../lib/expenseSupport";

export interface ProductionLookups {
  customers: Customer[];
  products: Product[];
  warehouses: Warehouse[];
  suppliers: Supplier[];
  employees: Employee[];
  accounts: { id: string; code?: string | null; name: string; type?: string | null; balance?: number | null }[];
  boms: ProductionBom[];
  expenseCategories: ExpenseCategoryOption[];
  productionParties: ProductionPartyOption[];
}

export async function fetchProductionLookupsAction(): Promise<
  ProductionActionResult<ProductionLookups>
> {
  try {
    await requirePermissionAction("can_view_production");
    const { user } = await getServerAuthContext();
    const admin = await createSupabaseAdminClient();
    const profile = user ? await fetchUserProfile(admin, user.id) : null;
    const access = resolveEffectiveAccess(profile);
    const [customers, products, warehouses, suppliers, employees, accounts, bomsRes, expenseCategories, productionParties] =
      await Promise.all([
      admin.from("customers").select("id,full_name,name,company_name").order("full_name").limit(250),
      // KIT-2: combined products (kits) hold no stock, so they are neither a material nor a finished product.
      admin.from("products").select("id,code,name,category,subcategory,unit,buy_price,sell_price,stock,min_stock,barcode,color,weight,extra_info,inventory_mode,full_sheet_length_m").not("is_composite", "is", true).order("name").limit(500),
      admin.from("warehouses").select("id,code,name,location,is_default,warehouse_type").order("name").limit(100),
      admin.from("suppliers").select("id,code,full_name,company_name,phone,balance").order("full_name").limit(250),
      admin.from("employees").select("id,employee_code,full_name,role,department,position,phone,base_salary,default_commission,status").eq("status", "active").order("full_name").limit(250),
      admin.from("accounts").select("*").order("name").limit(100),
      admin.from("production_boms").select(BOM_FIELDS).order("name").limit(250),
      fetchActiveExpenseCategories(admin),
      fetchProductionPartyOptions(admin),
    ]);

    const bomRows = (bomsRes.data || []) as Record<string, unknown>[];
    const bomIds = bomRows.map((row) => String(row.id));
    let itemRows: Record<string, unknown>[] = [];
    if (bomIds.length) {
      const { data } = await admin
        .from("production_bom_items")
        .select(BOM_ITEM_FIELDS)
        .in("bom_id", bomIds)
        .limit(2000);
      itemRows = (data || []) as Record<string, unknown>[];
    }
    const itemsByBom = new Map<string, ProductionBomItem[]>();
    for (const item of itemRows.map(mapBomItem)) {
      const list = itemsByBom.get(item.bom_id) || [];
      list.push(item);
      itemsByBom.set(item.bom_id, list);
    }

    // The fallback select (older databases without employees.position) has no position.
    type EmployeeLookupRow = Omit<NonNullable<typeof employees.data>[number], "position"> & {
      position?: string | null;
    };
    let employeeRows: EmployeeLookupRow[] | null = employees.data;
    if (employees.error) {
      const fallback = await admin
        .from("employees")
        .select("id,employee_code,full_name,role,department,phone,base_salary,default_commission,status")
        .eq("status", "active")
        .order("full_name")
        .limit(250);
      employeeRows = fallback.data;
    }

    const warehouseRows = filterWarehousesByScope(
      ((warehouses.data as Warehouse[]) || []),
      access.scopes
    );
    const accountRows = filterAccountsByScope(
      (payableAccounts(accounts.data) as ProductionLookups["accounts"]),
      access.scopes
    );

    return {
      success: true,
      data: {
        customers: (customers.data as Customer[]) || [],
        products: (products.data as Product[]) || [],
        warehouses: warehouseRows,
        suppliers: (suppliers.data as Supplier[]) || [],
        employees: ((employeeRows || []) as Record<string, unknown>[]).map(normalizeEmployee),
        accounts: accountRows,
        boms: bomRows.map((row) => ({
          id: String(row.id),
          finished_product_id: String(row.finished_product_id),
          name: String(row.name || ""),
          notes: (row.notes as string) || null,
          items: itemsByBom.get(String(row.id)) || [],
        })),
        expenseCategories,
        productionParties,
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function listProductionOrdersAction(): Promise<
  ProductionActionResult<ProductionOrder[]>
> {
  try {
    await requirePermissionAction("can_view_production");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await selectProductionOrders(admin, {
      orderCreatedAtDesc: true,
      limit: 50,
    });
    if (error) return { success: false, error: error.message || "Failed" };

    const orders = ((data || []) as Record<string, unknown>[]).map((row) => asOrder(row));
    const ids = orders.map((o) => o.id);
    if (!ids.length) return { success: true, data: orders };

    const [materialsResult, outsourcingRes, contractorsRes, expensesRes] = await Promise.all([
      selectProductionMaterialsWithFallback<Record<string, unknown>[]>(async (columns) => {
        const { data, error } = await admin
          .from("production_materials")
          .select(columns)
          .in("production_order_id", ids)
          .limit(5000);
        return { data: (data as Record<string, unknown>[] | null) ?? null, error };
      }),
      selectOutsourcingRows(admin, { orderIds: ids, limit: 1000 }),
      admin.from("production_contractors").select(CONTRACTOR_FIELDS).in("production_order_id", ids).limit(500),
      selectProductionExpensesForOrders(admin, ids),
    ]);

    const materials = await enrichMaterialRows(
      admin,
      ((materialsResult.data || []) as Record<string, unknown>[]).map(mapMaterial)
    );
    const outsourcing = ((outsourcingRes.data || []) as unknown as Record<string, unknown>[]).map(mapOutsourcing);
    const contractors = ((contractorsRes.data || []) as Record<string, unknown>[]).map(mapContractor);
    const expenses = expensesRes.error
      ? []
      : ((expensesRes.data || []) as Record<string, unknown>[]).map(mapExpense);

    const groupByOrder = <T extends { production_order_id: string }>(rows: T[]) => {
      const grouped = new Map<string, T[]>();
      for (const row of rows) {
        const current = grouped.get(row.production_order_id);
        if (current) current.push(row);
        else grouped.set(row.production_order_id, [row]);
      }
      return grouped;
    };
    const materialsByOrder = groupByOrder(materials);
    const outsourcingByOrder = groupByOrder(outsourcing);
    const contractorsByOrder = groupByOrder(contractors);
    const expensesByOrder = groupByOrder(expenses);

    for (const order of orders) {
      order.materials = materialsByOrder.get(order.id) || [];
      order.outsourcing = outsourcingByOrder.get(order.id) || [];
      order.contractors = contractorsByOrder.get(order.id) || [];
      order.expenses = expensesByOrder.get(order.id) || [];
    }

    return { success: true, data: orders };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function getProductionOrderAction(
  id: string
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_view_production");
    const admin = await createSupabaseAdminClient();
    const order = await loadOrderBundle(admin, id);
    if (!order) return { success: false, error: (await serverT())("production.errors.orderNotFound") };
    return { success: true, data: order };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export interface CreateProductionOrderInput {
  production_model?: ProductionModel;
  production_type?: ProductionCreationType;
  type: ProductionOrderType;
  custom_workflow?: CustomWorkflow | null;
  project_name: string;
  customer_id?: string | null;
  customer_name?: string | null;
  ousta_id?: string | null;
  subcontractor_id?: string | null;
  subcontractor_fee_percent?: number;
  finished_product_id?: string | null;
  custom_product_id?: string | null;
  quantity?: number;
  warehouse_id?: string | null;
  warehouse_name?: string | null;
  raw_material_warehouse_id?: string | null;
  furniture_warehouse_id?: string | null;
  total_project_price?: number;
  installation_fee?: number;
  advance_payment?: number;
  advance_account_id?: string | null;
  expected_delivery_date?: string | null;
  project_scope?: string | null;
  notes?: string | null;
  materials?: {
    product_id: string;
    warehouse_id?: string | null;
    warehouse_name?: string | null;
    quantity: number;
    unit_cost?: number;
    stage_no?: number;
    stage_label?: string | null;
    notes?: string | null;
  }[];
  outsourcing?: {
    supplier_id?: string | null;
    supplier_name?: string | null;
    material_description: string;
    sqm_quantity: number;
    price_per_sqm: number;
    notes?: string | null;
  }[];
  expenses?: {
    category: string;
    description: string;
    amount: number;
    expense_date?: string | null;
    account_id?: string | null;
    account_name?: string | null;
    notes?: string | null;
  }[];
  contractor?: {
    contractor_id?: string | null;
    contractor_name: string;
  } | null;
}

export async function createProductionOrderAction(
  input: CreateProductionOrderInput
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    const { user, profile } = await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();

    const productionModel = input.production_model
      ? normalizeProductionModel(input.production_model)
      : productionModelFromLegacy(
          normalizeType(normalizeProductionType(input.type ?? "")),
          input.custom_workflow
        );
    const legacy = legacyFromProductionModel(productionModel);
    const resolvedType = legacy.type;
    const resolvedWorkflow = legacy.custom_workflow;

    const projectName = input.project_name.trim();
    if (!projectName) return { success: false, error: (await serverT())("production.errors.projectNameRequired") };

    if (resolvedType === "Custom" && !resolvedWorkflow) {
      return { success: false, error: (await serverT())("production.errors.selectWorkflow") };
    }

    let finishedName: string | null = null;
    let finishedSellPrice = 0;
    const customProductId = input.custom_product_id || input.finished_product_id || null;

    if (resolvedType === "Series") {
      if (!input.finished_product_id) return { success: false, error: (await serverT())("production.errors.selectFinishedProduct") };
      const { data: product } = await admin
        .from("products")
        .select("id, name, sell_price")
        .eq("id", input.finished_product_id)
        .maybeSingle();
      if (!product) return { success: false, error: (await serverT())("production.errors.finishedProductNotFound") };
      finishedName = product.name as string;
      finishedSellPrice = num(product.sell_price);

      const { data: bom } = await admin
        .from("production_boms")
        .select("id")
        .eq("finished_product_id", input.finished_product_id)
        .maybeSingle();
      if (!bom && !input.materials?.length) {
        return { success: false, error: (await serverT())("production.errors.selectBomOrMaterials") };
      }
    }
    if (resolvedType === "Custom" && customProductId) {
      const { data: product } = await admin
        .from("products")
        .select("id, name")
        .eq("id", customProductId)
        .maybeSingle();
      finishedName = product?.name ? String(product.name) : null;
    }

    const qty = Math.max(1, num(input.quantity) || 1);
    let totalPrice = num(input.total_project_price);
    if (resolvedType === "Series" && totalPrice <= 0 && finishedSellPrice > 0) {
      totalPrice = finishedSellPrice * qty;
    }
    const installFee = num(input.installation_fee);
    const advance = num(input.advance_payment);
    const advanceAccountId =
      advance > 0 ? input.advance_account_id?.trim() || null : null;
    if (advance > 0 && !advanceAccountId) {
      return { success: false, error: (await serverT())("production.errors.advanceAccountRequired") };
    }

    const subcontractorFeePercent =
      productionModel === "subcontractor_custom"
        ? num(input.subcontractor_fee_percent) || DEFAULT_CONTRACTOR_COMMISSION
        : 0;
    const subcontractorFeeAmount =
      productionModel === "subcontractor_custom"
        ? (totalPrice * subcontractorFeePercent) / 100
        : 0;
    const productionType =
      input.production_type || productionModelToCreationType(productionModel);
    const contractorId =
      productionModel === "subcontractor_custom"
        ? input.subcontractor_id || input.contractor?.contractor_id || null
        : null;

    const insertPayload = omitEmptyOptionalText({
      order_no: createDocNo(resolvedType === "Series" ? "PRS" : "PRC"),
      production_model: productionModel,
      production_type: productionType,
      type: resolvedType,
      custom_workflow: resolvedType === "Custom" ? resolvedWorkflow : null,
      status: normalizeStatus(PRODUCTION_STATUS_DEFAULT),
      project_name: projectName,
      customer_id: input.customer_id || null,
      customer_name: input.customer_name?.trim() || null,
      ousta_id: input.ousta_id || null,
      subcontractor_id:
        productionModel === "subcontractor_custom" ? contractorId : null,
      contractor_id: contractorId,
      subcontractor_fee_percent: subcontractorFeePercent,
      subcontractor_fee_amount: subcontractorFeeAmount,
      finished_product_id: resolvedType === "Series" ? input.finished_product_id || null : customProductId,
      finished_product_name: finishedName,
      custom_product_id: resolvedType === "Custom" ? customProductId : null,
      quantity: qty,
      warehouse_id: input.warehouse_id || null,
      warehouse_name: input.warehouse_name || null,
      raw_material_warehouse_id: input.raw_material_warehouse_id || input.warehouse_id || null,
      furniture_warehouse_id: input.furniture_warehouse_id || input.warehouse_id || null,
      total_project_price: totalPrice,
      installation_fee: installFee,
      advance_payment: advance,
      advance_account_id: advanceAccountId,
      expected_delivery_date: input.expected_delivery_date || null,
      project_scope: input.project_scope?.trim() || null,
      terms:
        resolvedType === "Custom"
          ? defaultContractTermsAz(companyDisplayName(await getServerCompanyProfile(), PRODUCT_NAME))
          : null,
      notes: input.notes?.trim() || null,
      created_by: user.id,
    });

    const inserted = await mutateOmittingMissingColumns<Record<string, unknown>>(
      async (payload) => {
        const { data, error } = await insertProductionOrders(admin, payload).select("id,order_no").single();
        return { data: (data as Record<string, unknown>) || null, error };
      },
      insertPayload,
      { foldText: { project_scope: "notes", terms: "notes", terms_and_conditions: "notes" } }
    );

    if (inserted.error || !inserted.data) {
      return { success: false, error: inserted.error || (await serverT())("production.errors.documentNotCreated") };
    }
    const orderRow = inserted.data;

    const orderId = orderRow.id as string;

    if (resolvedType === "Series" && input.finished_product_id && !(input.materials?.length)) {
      const { data: bom } = await admin
        .from("production_boms")
        .select(BOM_FIELDS)
        .eq("finished_product_id", input.finished_product_id)
        .maybeSingle();
      if (bom) {
        const { data: bomItems } = await admin
          .from("production_bom_items")
          .select(BOM_ITEM_FIELDS)
          .eq("bom_id", String((bom as Record<string, unknown>).id));
        const rows = ((bomItems || []) as Record<string, unknown>[]).map((item) => {
          const lineQty = num(item.quantity) * qty;
          const unitCost = num(item.unit_cost);
          return {
            production_order_id: orderId,
            product_id: item.product_id,
            product_code: item.product_code,
            product_name: item.product_name,
            warehouse_id: item.warehouse_id,
            warehouse_name: item.warehouse_name,
            quantity: lineQty,
            unit: item.unit || "Ədəd",
            unit_cost: unitCost,
            stage_no: 1,
            issued: false,
          };
        });
        if (rows.length) {
          const materialInputs: MaterialInsertInput[] = rows.map((row) => ({
            production_order_id: String(row.production_order_id),
            product_id: String(row.product_id),
            product_code: (row.product_code as string) || null,
            product_name: String(row.product_name),
            warehouse_id: (row.warehouse_id as string) || null,
            warehouse_name: (row.warehouse_name as string) || null,
            quantity: num(row.quantity),
            unit: String(row.unit || "Ədəd"),
            unit_cost: num(row.unit_cost),
            stage_no: num(row.stage_no) || 1,
            issued: false,
          }));
          const matError = await insertMaterialRows(admin, materialInputs);
          if (matError) return { success: false, error: matError };
        }
      }
    }

    const failCreatedOrder = async (message: string): Promise<ProductionActionResult<ProductionOrder>> => {
      await admin.from("production_orders").delete().eq("id", orderId);
      return { success: false, error: message };
    };

    if (input.materials?.length) {
      const productIds = [...new Set(input.materials.map((row) => row.product_id).filter(Boolean))];
      // products has no warehouse_id column: asking for it made this query fail, so every order
      // created with materials was deleted again with a "column does not exist" error.
      const { data: products, error: productsError } = await admin
        .from("products")
        .select("id,code,name,unit,buy_price,inventory_mode")
        .in("id", productIds);
      if (productsError) return failCreatedOrder(productsError.message);

      const productsById = new Map((products || []).map((product) => [product.id, product]));
      const materialInputs: MaterialInsertInput[] = [];
      for (const item of input.materials) {
        const product = productsById.get(item.product_id);
        const quantity = num(item.quantity);
        if (!product || quantity <= 0) continue;
        const unitCost = item.unit_cost == null ? num(product.buy_price) : num(item.unit_cost);
        materialInputs.push({
          production_order_id: orderId,
          product_id: product.id,
          product_code: product.code,
          product_name: product.name,
          warehouse_id: item.warehouse_id || input.warehouse_id || null,
          warehouse_name: item.warehouse_name || input.warehouse_name || null,
          quantity,
          unit: product.unit || "Ədəd",
          unit_cost: unitCost,
          stage_no: Math.max(1, Math.round(num(item.stage_no) || 1)),
          stage_label: item.stage_label?.trim() || null,
          notes: item.notes?.trim() || null,
          issued: false,
          created_by: user.id,
        });
      }

      if (materialInputs.length !== input.materials.length) {
        return failCreatedOrder((await serverT())("production.errors.invalidMaterialLines"));
      }
      const materialsError = await insertMaterialRows(admin, materialInputs);
      if (materialsError) return failCreatedOrder(materialsError);
    }

    if (input.outsourcing?.length) {
      const rows: OutsourcingInsertInput[] = [];
      for (const item of input.outsourcing) {
        const quantity = num(item.sqm_quantity);
        const price = num(item.price_per_sqm);
        const description = item.material_description?.trim();
        if (!description || quantity <= 0 || price < 0) continue;
        rows.push({
          production_order_id: orderId,
          supplier_id: item.supplier_id || null,
          supplier_name: item.supplier_name?.trim() || null,
          material_description: description,
          sqm_quantity: quantity,
          price_per_sqm: price,
          notes: item.notes?.trim() || null,
        });
      }
      if (rows.length !== input.outsourcing.length) {
        return failCreatedOrder((await serverT())("production.errors.invalidOutsourcingLines"));
      }
      const outsourcingResult = await insertOutsourcingRows(admin, rows);
      if (outsourcingResult.error) return failCreatedOrder(outsourcingResult.error);
    }

    if (input.contractor?.contractor_name?.trim()) {
      const { error: contractorError } = await admin.from("production_contractors").insert([
        {
          production_order_id: orderId,
          contractor_name: input.contractor.contractor_name.trim(),
          commission_percentage: subcontractorFeePercent || DEFAULT_CONTRACTOR_COMMISSION,
          calculated_fee: subcontractorFeeAmount || (totalPrice * DEFAULT_CONTRACTOR_COMMISSION) / 100,
        },
      ]);
      if (contractorError) return failCreatedOrder(contractorError.message);
    }

    for (const item of input.expenses || []) {
      const description = item.description?.trim();
      const amount = num(item.amount);
      const category = String(item.category || "").trim();
      if (!description || amount <= 0 || !category) {
        return failCreatedOrder((await serverT())("production.errors.invalidSideCostLines"));
      }

      const expenseNotes = buildProductionExpenseNotes(description, null, item.notes);

      if (item.account_id) {
        const posted = await postFinanceSideExpense({
          amount,
          accountId: item.account_id,
          orderId,
          orderNo: String(orderRow.order_no),
          description,
          category,
          expenseDate: item.expense_date,
          accountName: item.account_name,
          notes: expenseNotes,
          actorName: actorName(profile),
        });
        if (!posted.ok) return failCreatedOrder(posted.error);
        continue;
      }

      const inserted = await insertProductionExpenseRow(admin, {
        production_order_id: orderId,
        category,
        description,
        amount,
        expense_date: item.expense_date,
        account_id: item.account_id,
        account_name: item.account_name,
        notes: expenseNotes,
        created_by: user.id,
      }, await serverT());
      if (inserted.error) return failCreatedOrder(inserted.error);
    }

    const reservationResult = await syncProductionReservations(admin, orderId);
    if (!reservationResult.ok) return failCreatedOrder(reservationResult.error || (await serverT())("production.errors.reservationNotCreated"));

    const bundled = await loadOrderBundle(admin, orderId);
    if (bundled && advance > 0 && advanceAccountId) {
      const adv = await syncProductionAdvancePayment(admin, bundled, {
        accountId: advanceAccountId,
      });
      if (!adv.ok) return failCreatedOrder(adv.error || (await serverT())("production.errors.advancePaymentNotRecorded"));
    }

    const order = await loadOrderBundle(admin, orderId);
    return { success: true, data: order || asOrder(orderRow as Record<string, unknown>) };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

async function syncProductionAdvancePayment(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  order: ProductionOrder,
  options?: { accountId?: string | null; amount?: number }
): Promise<{ ok: boolean; error?: string }> {
  if (order.advance_transaction_id) return { ok: true };

  const amount = options?.amount ?? order.advance_payment;
  if (amount <= 0) return { ok: true };

  const accountId = (options?.accountId ?? order.advance_account_id)?.trim();
  if (!accountId) {
    return { ok: false, error: (await serverT())("production.errors.advanceAccountRequired") };
  }
  if (!order.customer_id) {
    return { ok: false, error: (await serverT())("production.errors.advanceCustomerRequired") };
  }

  const posted = await recordProductionAdvancePayment(admin, {
    orderId: order.id,
    accountId,
    amount,
  });
  if (!posted.ok) return { ok: false, error: posted.error };
  return { ok: true };
}

export interface UpdateProductionOrderInput {
  project_name?: string;
  customer_id?: string | null;
  customer_name?: string | null;
  total_project_price?: number;
  installation_fee?: number;
  advance_payment?: number;
  advance_account_id?: string | null;
  expected_delivery_date?: string | null;
  project_scope?: string | null;
  terms?: string | null;
  notes?: string | null;
}

export async function updateProductionOrderAction(
  id: string,
  patch: UpdateProductionOrderInput
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const current = await loadOrderBundle(admin, id);
    if (!current) return { success: false, error: (await serverT())("production.errors.documentNotFound") };

    const totalPrice =
      patch.total_project_price !== undefined ? num(patch.total_project_price) : current.total_project_price;
    const installFee =
      patch.installation_fee !== undefined ? num(patch.installation_fee) : current.installation_fee;
    const advance =
      patch.advance_payment !== undefined ? num(patch.advance_payment) : current.advance_payment;
    const advanceAccountId =
      patch.advance_account_id !== undefined
        ? patch.advance_account_id?.trim() || null
        : current.advance_account_id;

    if (advance > 0 && !advanceAccountId) {
      return { success: false, error: (await serverT())("production.errors.advanceAccountRequired") };
    }

    const { error } = await mutateOmittingMissingColumns(
      async (payload) => {
        const result = await updateProductionOrders(admin, payload).eq("id", id).select("id").maybeSingle();
        return { data: result.data, error: result.error };
      },
      {
        project_name: patch.project_name?.trim() ?? current.project_name,
        customer_id: patch.customer_id === undefined ? current.customer_id : patch.customer_id,
        customer_name:
          patch.customer_name === undefined ? current.customer_name : patch.customer_name?.trim() || null,
        total_project_price: totalPrice,
        installation_fee: installFee,
        advance_payment: advance,
        advance_account_id: advanceAccountId,
        expected_delivery_date:
          patch.expected_delivery_date === undefined
            ? current.expected_delivery_date
            : patch.expected_delivery_date,
        project_scope:
          patch.project_scope === undefined ? current.project_scope : patch.project_scope?.trim() || null,
        terms: patch.terms === undefined ? current.terms : patch.terms,
        notes: patch.notes === undefined ? current.notes : patch.notes?.trim() || null,
        type: normalizeProductionType(current.type),
        status: current.status,
        updated_at: new Date().toISOString(),
      },
      { foldText: { project_scope: "notes", terms: "notes", terms_and_conditions: "notes" } }
    );

    if (error) return { success: false, error };

    if (current.custom_workflow === "subcontractor") {
      await recastContractorFee(admin, id, totalPrice);
    }

    const updatedOrder = await loadOrderBundle(admin, id);
    if (!updatedOrder) return { success: true, data: undefined };

    if (advance > 0 && !updatedOrder.advance_transaction_id) {
      const adv = await syncProductionAdvancePayment(admin, updatedOrder, {
        accountId: advanceAccountId,
        amount: advance,
      });
      if (!adv.ok) return { success: false, error: adv.error || (await serverT())("production.errors.advanceNotRecorded") };
    }

    const order = await loadOrderBundle(admin, id);
    return { success: true, data: order || updatedOrder };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

async function runProductionMaterialIssueEvent(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  orderId: string,
  options?: { materialIds?: string[]; updateStatus?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await admin.rpc("process_production_material_issue_event", {
    p_order_id: orderId,
    p_material_ids: options?.materialIds?.length ? options.materialIds : undefined,
    p_update_status: options?.updateStatus,
  });

  if (error) return { ok: false, error: error.message };

  const payload = (data ?? null) as { success?: boolean; error?: string } | null;
  if (payload?.success === false && payload.error) {
    return { ok: false, error: String(payload.error) };
  }

  return { ok: true };
}

async function runProductionReadyEvent(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  orderId: string
): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await admin.rpc("process_production_ready_event", {
    p_order_id: orderId,
  });

  if (error) return { ok: false, error: error.message };

  const payload = (data ?? null) as { success?: boolean; error?: string } | null;
  if (payload?.success === false && payload.error) {
    return { ok: false, error: String(payload.error) };
  }

  return { ok: true };
}

async function issueMaterialRow(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  material: ProductionMaterial,
  options?: { updateStatus?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  if (material.issued) return { ok: true };

  if (material.product_id && material.inventory_mode === POLYWOOD_INVENTORY_MODE) {
    const polywood = await allocateProductionMaterialPolywood(admin, {
      productId: material.product_id,
      warehouseId: material.warehouse_id || "",
      quantity: material.quantity,
      polywoodMode:
        material.polywood_sale_mode ||
        (material.inventory_mode === POLYWOOD_INVENTORY_MODE ? "linear_m" : null),
      referenceId: material.id,
    });
    if (!polywood.ok) return { ok: false, error: polywood.error };

    await updateMaterialOmittingMissingColumns(admin, material.id, {
      polywood_length_m: polywood.polywoodLengthM ?? material.polywood_length_m,
      polywood_cut_details: (polywood.cutDetails as unknown as Record<string, unknown>) ?? null,
    });

    const polywoodQty = num(polywood.polywoodLengthM ?? material.quantity);
    if (polywoodQty > 0) {
      await recordStockMovement(admin, {
        productId: material.product_id,
        warehouseId: material.warehouse_id || null,
        movementType: "out",
        quantity: polywoodQty,
        unit: material.unit || "Metr",
        referenceType: "production",
        referenceId: material.production_order_id,
        sourceLineId: material.id,
        description: "İstehsalat üçün material",
      });
    }
  }

  const issued = await runProductionMaterialIssueEvent(admin, material.production_order_id, {
    materialIds: [material.id],
    updateStatus: options?.updateStatus ?? false,
  });
  if (!issued.ok) {
    return {
      ok: false,
      error: await materialIssueError(issued.error),
    };
  }

  return { ok: true };
}

async function issuePartialMaterialQuantity(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  material: ProductionMaterial,
  issueQty: number
): Promise<{ ok: boolean; error?: string }> {
  const qty = Math.max(0, num(issueQty));
  if (qty <= 0) return { ok: true };
  if (qty >= num(material.quantity)) {
    return issueMaterialRow(admin, material);
  }

  if (material.product_id && material.inventory_mode === POLYWOOD_INVENTORY_MODE) {
    const polywood = await allocateProductionMaterialPolywood(admin, {
      productId: material.product_id,
      warehouseId: material.warehouse_id || "",
      quantity: qty,
      polywoodMode: material.polywood_sale_mode || "linear_m",
      referenceId: material.id,
    });
    if (!polywood.ok) return { ok: false, error: polywood.error };

    const polywoodQty = num(polywood.polywoodLengthM ?? qty);
    if (polywoodQty > 0) {
      await recordStockMovement(admin, {
        productId: material.product_id,
        warehouseId: material.warehouse_id || null,
        movementType: "out",
        quantity: polywoodQty,
        unit: material.unit || "Metr",
        referenceType: "production",
        referenceId: material.production_order_id,
        sourceLineId: material.id,
        description: "İstehsalat üçün material (qismən)",
      });
    }
    return { ok: true };
  }

  if (material.product_id) {
    await recordStockMovement(admin, {
      productId: material.product_id,
      warehouseId: material.warehouse_id || null,
      movementType: "out",
      quantity: qty,
      unit: material.unit || "Ədəd",
      referenceType: "production",
      referenceId: material.production_order_id,
      sourceLineId: material.id,
      description: "İstehsalat üçün material (qismən)",
    });
  }

  return { ok: true };
}

async function syncProductionReservations(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  orderId: string
): Promise<{ ok: boolean; error?: string }> {
  const materials = await selectMaterialsForOrder(admin, { orderId });
  const rows = materials
    .filter((material) => !material.issued && material.product_id && num(material.quantity) > 0)
    .map((material) => ({
      production_order_id: orderId,
      production_material_id: material.id,
      product_id: material.product_id!,
      warehouse_id: material.warehouse_id || null,
      quantity: num(material.quantity),
      status: "reserved",
    }));
  if (!rows.length) return { ok: true };

  const { error } = await admin
    .from("production_stock_reservations")
    .upsert(rows, { onConflict: "production_material_id", ignoreDuplicates: true });
  if (error && !isMissingRelation(error)) return { ok: false, error: error.message };
  return { ok: true };
}

async function allocateOrderMaterials(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  order: ProductionOrder
): Promise<{ ok: boolean; error?: string }> {
  const pending = order.materials.filter((material) => !material.issued);

  if (!order.materials.length || !pending.length) {
    return { ok: true };
  }

  for (const material of pending) {
    if (!material.product_id) continue;
    if (material.inventory_mode === POLYWOOD_INVENTORY_MODE) {
      const polywood = await allocateProductionMaterialPolywood(admin, {
        productId: material.product_id,
        warehouseId: material.warehouse_id || "",
        quantity: material.quantity,
        polywoodMode: material.polywood_sale_mode || "linear_m",
        referenceId: material.id,
      });
      if (!polywood.ok) {
        return {
          ok: false,
          error: (await serverT())("production.errors.materialIssueFor", { name: String(material.product_name || material.product_code), error: String(polywood.error) }),
        };
      }
      await updateMaterialOmittingMissingColumns(admin, material.id, {
        polywood_length_m: polywood.polywoodLengthM ?? material.polywood_length_m,
        polywood_cut_details: (polywood.cutDetails as unknown as Record<string, unknown>) ?? null,
      });

      const polywoodQty = num(polywood.polywoodLengthM ?? material.quantity);
      if (polywoodQty > 0) {
        await recordStockMovement(admin, {
          productId: material.product_id,
          warehouseId: material.warehouse_id || null,
          movementType: "out",
          quantity: polywoodQty,
          unit: material.unit || "Metr",
          referenceType: "production",
          referenceId: order.id,
          sourceLineId: material.id,
          description: "İstehsalat üçün material",
        });
      }
    }
  }

  const issued = await runProductionMaterialIssueEvent(admin, order.id, { updateStatus: true });
  if (!issued.ok) {
    return {
      ok: false,
      error: await materialIssueError(issued.error),
    };
  }

  return { ok: true };
}

export async function updateProductionStatusAction(
  id: string,
  nextStatus: ProductionStatus,
  deliverOptions?: {
    advanceAccountId?: string | null;
    header?: UpdateProductionOrderInput;
  }
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();

    if (deliverOptions?.header && nextStatus === "Delivered") {
      const saved = await updateProductionOrderAction(id, deliverOptions.header);
      if (!saved.success) {
        return { success: false, error: saved.error || (await serverT())("production.errors.orderDataNotSaved") };
      }
    }

    const order = await loadOrderBundle(admin, id);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };

    const currentStatus = toProductionStatusDbKey(order.status);
    const next = toProductionStatusDbKey(nextStatus);
    const allowedNext = PRODUCTION_STATUS_NEXT[currentStatus];
    if (!allowedNext || allowedNext !== next) {
      return { success: false, error: (await serverT())("production.errors.statusTransitionNotAllowed") };
    }

    if (next === "In-Progress") {
      const hasPendingMaterials = order.materials.some(
        (material) => !material.issued && material.product_id && num(material.quantity) > 0
      );
      if (hasPendingMaterials) {
        const alloc = await allocateOrderMaterials(admin, order);
        if (!alloc.ok) return { success: false, error: alloc.error || (await serverT())("production.errors.materialIssueFailed") };
      }

      const refreshed = await loadOrderBundle(admin, id);
      if (!refreshed || refreshed.status !== "In-Progress") {
        const { error } = await updateProductionOrders(admin, {
          status: "In-Progress",
          updated_at: new Date().toISOString(),
        }).eq("id", id);
        if (error) return { success: false, error: error.message };
      }
    }

    if (next === "Ready" && order.type === "Series") {
      const pendingMaterials = order.materials.filter((material) => !material.issued);
      if (pendingMaterials.length) {
        return {
          success: false,
          error: (await serverT())("production.errors.allBomMaterialsRequired"),
        };
      }
      if (!order.finished_goods_posted) {
        if (!order.finished_product_id) {
          return { success: false, error: (await serverT())("production.errors.finishedProductNotSet") };
        }
        const ready = await runProductionReadyEvent(admin, id);
        if (!ready.ok) {
          return { success: false, error: ready.error || (await serverT())("production.errors.finishedProductNotStocked") };
        }
        const updatedReady = await loadOrderBundle(admin, id);
        return { success: true, data: updatedReady || undefined };
      }
    }

    if (next === "Delivered") {
      const delivery = await completeProductionDelivery(
        admin,
        id,
        deliverOptions?.advanceAccountId ?? order.advance_account_id ?? null,
        order,
        await serverT()
      );
      if (!delivery.ok) {
        return { success: false, error: delivery.error || (await serverT())("production.errors.deliverySyncFailed") };
      }
      const updated = await loadOrderBundle(admin, id);
      return { success: true, data: updated || undefined };
    }

    if (next === "In-Progress") {
      const updatedInProgress = await loadOrderBundle(admin, id);
      return { success: true, data: updatedInProgress || undefined };
    }

    const { error } = await updateProductionOrders(admin, {
      status: next,
      updated_at: new Date().toISOString(),
    }).eq("id", id);
    if (error) return { success: false, error: error.message };

    const updated = await loadOrderBundle(admin, id);
    return { success: true, data: updated || undefined };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

/** Manual delivery sync — runs atomic RPC without advancing workflow status first. */
export async function syncProductionDeliveryAction(
  id: string,
  accountId?: string | null
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const order = await loadOrderBundle(admin, id);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (normalizeProductionType(order.type) !== "Custom") {
      return { success: false, error: (await serverT())("production.errors.deliveryCustomOnly") };
    }

    if (order.status === "Delivered" && !order.sale_id) {
      const { error: resetError } = await updateProductionOrders(admin, {
        status: "Ready",
        updated_at: new Date().toISOString(),
      }).eq("id", id);
      if (resetError) return { success: false, error: resetError.message };
    }

    const effectiveAccountId = accountId ?? order.advance_account_id ?? null;
    const delivery = await completeProductionDelivery(admin, id, effectiveAccountId, {
      ...order,
      status: order.status === "Delivered" && !order.sale_id ? "Ready" : order.status,
    }, await serverT());
    if (!delivery.ok) {
      return { success: false, error: delivery.error || (await serverT())("production.errors.deliverySyncFailed") };
    }

    const updated = await loadOrderBundle(admin, id);
    return { success: true, data: updated || undefined };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export type { AddProductionMaterialInput } from "../lib/materialInsert";

export async function addProductionMaterialAction(
  orderId: string,
  input: AddProductionMaterialInput
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    const { user, profile } = await requireProductionIssuePermission();
    const admin = await createSupabaseAdminClient();
    const order = await loadProductionOrderHeader(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (order.status === "Delivered") return { success: false, error: (await serverT())("production.errors.deliveredNoMaterialAdd") };

    const safeInput = sanitizeAddProductionMaterialInput(input);
    const addQty = num(safeInput.quantity);
    if (addQty <= 0) return { success: false, error: (await serverT())("production.errors.quantityPositive") };

    const resolved = await resolveProductionProduct(admin, {
      product_id: safeInput.product_id,
      product_name: safeInput.product_name,
      product_code: safeInput.product_code,
      warehouse_id: safeInput.warehouse_id,
    }, await serverT());
    if ("error" in resolved) {
      return { success: false, error: resolved.error };
    }
    const p = resolved.product;
    const inputUnitCost = num(safeInput.unit_cost);
    const unitCost = inputUnitCost > 0 ? inputUnitCost : num(p.buy_price);
    const inventoryMode = p.inventory_mode === POLYWOOD_INVENTORY_MODE ? POLYWOOD_INVENTORY_MODE : "standard";
    const stageNo = Math.max(1, Math.round(num(safeInput.stage_no) || 1));
    const issueNow = Boolean(safeInput.issue_now) || order.status !== "Draft";

    const warehouseId = safeInput.warehouse_id || null;
    const existingMaterials = await selectMaterialsForOrder(admin, { orderId });
    const existingMaterial = existingMaterials.find(
      (row) => row.product_id === p.id && (row.warehouse_id || null) === warehouseId
    );

    let issueQty = addQty;
    let deficitQty = 0;

    if (warehouseId) {
      const { data: warehouse } = await admin
        .from("warehouses")
        .select("warehouse_type")
        .eq("id", warehouseId)
        .maybeSingle();

      const warehouseStock = await getWarehouseProductAvailableStock(admin, {
        warehouseId,
        productId: p.id,
        globalStock: Number(p.stock) || 0,
        inventoryMode: p.inventory_mode,
        warehouseType: (warehouse as { warehouse_type?: string | null } | null)?.warehouse_type ?? null,
      });

      const workflow = computeMaterialWorkflow(addQty, warehouseStock);
      issueQty = workflow.issueQty;
      deficitQty = workflow.deficit;
    }

    if (deficitQty > 0 && !safeInput.confirm_deficit_purchase) {
      return {
        success: false,
        error: "SHORTAGE_CONFIRMATION_REQUIRED",
      };
    }

    const totalQty = existingMaterial ? num(existingMaterial.quantity) + addQty : addQty;
    let material: ProductionMaterial;

    if (existingMaterial) {
      const updated = await updateMaterialOmittingMissingColumns(admin, existingMaterial.id, {
        quantity: totalQty,
        unit_price: unitCost,
        total_price: totalQty * unitCost,
        unit_cost: unitCost,
        line_cost: totalQty * unitCost,
      });
      if (!updated.ok) {
        return { success: false, error: updated.error || (await serverT())("production.errors.materialNotUpdated") };
      }
      const refreshed = await selectMaterialRowById(admin, existingMaterial.id);
      if (!refreshed) {
        return { success: false, error: (await serverT())("production.errors.materialNotFound") };
      }
      material = refreshed;
    } else {
      const insertedMaterial = await insertMaterialRow(admin, {
        production_order_id: orderId,
        product_id: p.id,
        product_code: p.code,
        product_name: p.name,
        warehouse_id: safeInput.warehouse_id || null,
        warehouse_name: safeInput.warehouse_name || null,
        quantity: addQty,
        unit: inventoryMode === POLYWOOD_INVENTORY_MODE ? "Metr" : p.unit || "Ədəd",
        unit_cost: unitCost,
        polywood_sale_mode:
          inventoryMode === POLYWOOD_INVENTORY_MODE ? safeInput.polywood_sale_mode || "linear_m" : null,
        stage_no: stageNo,
        stage_label: safeInput.stage_label?.trim() || null,
        notes: safeInput.notes?.trim() || null,
        issued: false,
        created_by: user.id,
        created_by_name: actorName(profile),
      });

      if (insertedMaterial.error || !insertedMaterial.material) {
        const debug = `Product ID: ${p.id} | Warehouse: ${safeInput.warehouse_id || "null"} | Qty: ${addQty}`;
        return {
          success: false,
          error: `${formatProductionDbError(insertedMaterial.error || (await serverT())("production.errors.materialNotAdded"), await serverT())} — ${debug}`,
        };
      }
      material = insertedMaterial.material;
      // LOT-3: the lots chosen for this new line; the issue event reads them (a new material is
      // issued whole). Skipped while LOT_TRACKING is off or before the column exists.
      if (safeInput.lots?.length && isLotTrackingEnabled()) {
        await updateMaterialOmittingMissingColumns(admin, material.id, { lots: safeInput.lots });
      }
    }

    const reservationResult = await syncProductionReservations(admin, orderId);
    if (!reservationResult.ok) {
      if (!existingMaterial) {
        await admin.from("production_materials").delete().eq("id", material.id);
      }
      return { success: false, error: reservationResult.error || (await serverT())("production.errors.reservationNotCreated") };
    }

    if (issueNow && issueQty > 0) {
      const alloc = await issuePartialMaterialQuantity(admin, material, issueQty);
      if (!alloc.ok) {
        if (!existingMaterial) {
          await admin.from("production_materials").delete().eq("id", material.id);
        } else {
          await updateMaterialOmittingMissingColumns(admin, existingMaterial.id, {
            quantity: num(existingMaterial.quantity),
            unit_price: existingMaterial.unit_cost,
            total_price: existingMaterial.line_cost,
            unit_cost: existingMaterial.unit_cost,
            line_cost: existingMaterial.line_cost,
          });
        }
        return { success: false, error: alloc.error || (await serverT())("production.errors.materialIssueFailed") };
      }
      if (deficitQty === 0) {
        await updateProductionOrders(admin, { materials_allocated: true }).eq("id", orderId);
        const issuedMaterial = await selectMaterialRowById(admin, material.id);
        if (issuedMaterial) material = issuedMaterial;
      }
    }

    if (deficitQty > 0 && warehouseId && safeInput.confirm_deficit_purchase) {
      await createPurchaseRequestInternal(admin, {
        orderId,
        product: p,
        warehouseId,
        quantity: deficitQty,
        userId: user.id,
        notes: `Stok çatışmır (tələb: ${addQty}, anbardan verildi: ${issueQty}, çatışmayan: ${deficitQty})`,
      });
    }

    return {
      success: true,
      data: orderCollectionDelta(order, {
        materials: [material],
        materials_allocated: deficitQty === 0 && issueNow ? true : order.materials_allocated,
      }),
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function issueProductionStageAction(
  orderId: string,
  stageNo: number
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requireProductionIssuePermission();
    const admin = await createSupabaseAdminClient();
    const order = await loadProductionOrderHeader(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (order.status === "Delivered") {
      return { success: false, error: (await serverT())("production.errors.deliveredNoMaterialIssue") };
    }

    const stage = Math.max(1, Math.round(stageNo));
    const pending = await selectMaterialsForOrder(admin, {
      orderId,
      stageNo: stage,
      issued: false,
    });
    if (!pending.length) return { success: false, error: (await serverT())("production.errors.noPendingStageMaterials") };

    for (const material of pending) {
      const result = await issueMaterialRow(admin, material);
      if (!result.ok) return { success: false, error: result.error || (await serverT())("production.errors.materialIssueFailed") };
    }

    await updateProductionOrders(admin, { materials_allocated: true }).eq("id", orderId);
    const issuedMaterials = await selectMaterialsForOrder(admin, {
      orderId,
      ids: pending.map((row) => row.id),
    });
    return {
      success: true,
      data: orderCollectionDelta(order, {
        materials: issuedMaterials,
        materials_allocated: true,
      }),
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function issueProductionMaterialAction(
  orderId: string,
  materialId: string
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requireProductionIssuePermission();
    const admin = await createSupabaseAdminClient();
    const order = await loadProductionOrderHeader(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    const material = await selectMaterialRowById(admin, materialId);
    if (!material) return { success: false, error: (await serverT())("production.errors.materialNotFound") };
    if (material.issued) {
      return { success: true, data: orderCollectionDelta(order, { materials: [material] }) };
    }

    const result = await issueMaterialRow(admin, material);
    if (!result.ok) return { success: false, error: result.error || (await serverT())("production.errors.materialIssueFailed") };
    await updateProductionOrders(admin, { materials_allocated: true }).eq("id", orderId);
    const issuedMaterial = await selectMaterialRowById(admin, materialId);
    return {
      success: true,
      data: orderCollectionDelta(order, {
        materials: [issuedMaterial || material],
        materials_allocated: true,
      }),
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function removeProductionMaterialAction(
  orderId: string,
  materialId: string
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requireProductionIssuePermission();
    const admin = await createSupabaseAdminClient();
    const material = await selectMaterialRowById(admin, materialId);
    if (!material || material.production_order_id !== orderId) {
      return { success: false, error: (await serverT())("production.errors.materialNotFound") };
    }

    if (material.issued && material.product_id) {
      if (material.inventory_mode !== POLYWOOD_INVENTORY_MODE) {
        const restored = await returnIssuedMaterialStock(admin, material.id);
        if (!restored.ok) {
          return {
            success: false,
            error: (await serverT())("production.errors.stockNotRestored", { name: material.product_name, error: String(restored.error) }),
          };
        }
      }
    }

    await admin
      .from("production_stock_reservations")
      .delete()
      .eq("production_material_id", materialId);

    await cancelPendingPurchaseRequestsForProduct(admin, orderId, material.product_id);

    const { error } = await admin.from("production_materials").delete().eq("id", materialId);
    if (error) return { success: false, error: error.message };

    const updated = await loadOrderBundle(admin, orderId);
    return { success: true, data: updated || undefined };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export interface AddOutsourcingInput {
  supplier_id?: string | null;
  supplier_name?: string | null;
  material_description: string;
  sqm_quantity: number;
  price_per_sqm: number;
  notes?: string | null;
}

export async function addProductionOutsourcingAction(
  orderId: string,
  input: AddOutsourcingInput
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const order = await loadProductionOrderHeader(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (order.type !== "Custom") return { success: false, error: (await serverT())("production.errors.outsourcingCustomOnly") };

    const sqm = num(input.sqm_quantity);
    const price = num(input.price_per_sqm);
    if (!input.material_description.trim()) return { success: false, error: (await serverT())("production.errors.materialDescriptionRequired") };
    if (sqm <= 0 || price < 0) return { success: false, error: (await serverT())("production.errors.invalidAreaOrPrice") };

    const inserted = await insertOutsourcingRows(admin, [
      {
        production_order_id: orderId,
        supplier_id: input.supplier_id || null,
        supplier_name: input.supplier_name?.trim() || null,
        material_description: input.material_description.trim(),
        sqm_quantity: sqm,
        price_per_sqm: price,
        notes: input.notes?.trim() || null,
      },
    ]);
    if (inserted.error) return { success: false, error: inserted.error };

    return {
      success: true,
      data: orderCollectionDelta(order, { outsourcing: inserted.rows }),
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function removeProductionOutsourcingAction(
  orderId: string,
  outsourcingId: string
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const { error } = await admin
      .from("production_outsourcing")
      .delete()
      .eq("id", outsourcingId)
      .eq("production_order_id", orderId);
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

async function postFinanceSideExpense(
  input: {
    amount: number;
    accountId: string;
    orderId: string;
    orderNo: string;
    description: string;
    category: string;
    expenseDate?: string | null;
    accountName?: string | null;
    notes?: string | null;
    actorName?: string | null;
  }
): Promise<{ ok: true; expenseId: string } | { ok: false; error: string }> {
  const notes = [input.notes, `İstehsalat ${input.orderNo}: ${input.description}`]
    .filter(Boolean)
    .join("\n")
    .slice(0, 500);
  const code = `EXP-${Math.floor(1000 + Math.random() * 9000)}`;
  const client = await createSupabaseServerClient();
  const { data, error } = await client.rpc("create_production_expense_atomic", {
    p_production_order_id: input.orderId,
    p_code: code,
    p_category: input.category,
    p_description: input.description,
    p_amount: input.amount,
    p_expense_date: input.expenseDate || new Date().toISOString().slice(0, 10),
    p_account_id: input.accountId,
    p_account_name: input.accountName || undefined,
    p_notes: notes || undefined,
    p_actor_name: input.actorName || undefined,
  });
  if (error || !data) {
    const admin = await createSupabaseAdminClient();
    const inserted = await insertProductionExpenseRow(admin, {
      production_order_id: input.orderId,
      category: input.category,
      description: input.description,
      amount: input.amount,
      expense_date: input.expenseDate,
      account_id: input.accountId,
      account_name: input.accountName,
      notes,
      created_by_name: input.actorName,
    }, await serverT());
    if (inserted.data) {
      return { ok: true, expenseId: inserted.data.id };
    }
    return {
      ok: false,
      error:
        inserted.error ||
        error?.message ||
        (await serverT())("production.errors.atomicExpenseMissing"),
    };
  }
  return { ok: true, expenseId: String(data) };
}

export interface AddProductionExpenseInput {
  /** Legacy name or id; the forms send category_id + category_name instead. */
  category?: string;
  category_id?: string | null;
  category_name?: string | null;
  description: string;
  amount: number;
  expense_date?: string | null;
  account_id?: string | null;
  account_name?: string | null;
  contractor_id?: string | null;
  contractor_name?: string | null;
  notes?: string | null;
}

async function postProductionExpenseCashTransaction(
  client: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  input: {
    accountId: string;
    amount: number;
    category: string;
    orderId: string;
    orderNo: string;
    description: string;
    notes: string;
    expenseDate?: string | null;
    expenseId?: string | null;
  }
): Promise<{ ok: true; transactionId: string } | { ok: false; error: string }> {
  const memo = `İstehsalat ${input.orderNo}: ${input.notes}`.slice(0, 500);
  // post_production_expense_cash checks can_manage_production in the database and posts through
  // post_cash_transaction, which logged-in users cannot call directly (SEC-2).
  const posted = await client.rpc("post_production_expense_cash", {
    p_account_id: input.accountId,
    p_amount: input.amount,
    p_category: input.category,
    p_notes: memo,
    p_production_order_id: input.orderId,
    p_source_id: input.expenseId || undefined,
  });

  if (posted.error || !posted.data) {
    return {
      ok: false,
      error: mapRpcError(posted.error?.message || (await serverT())("production.errors.cashOperationNotRecorded"), await serverT()),
    };
  }

  const transactionId = String(posted.data);
  await client
    .from("transactions")
    .update({
      unified_type: "EXPENSE",
      reference_type: "production_expense",
      reference_id: input.expenseId || null,
      description: input.description,
      transaction_date: input.expenseDate || new Date().toISOString(),
    } as never)
    .eq("id", transactionId);

  return { ok: true, transactionId };
}

export async function addProductionExpenseAction(
  orderId: string,
  input: AddProductionExpenseInput
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    const { user, profile } = await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const client = await createSupabaseServerClient();
    const order = await loadProductionOrderHeader(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (order.status === "Delivered") {
      return { success: false, error: (await serverT())("production.errors.deliveredNoExpense") };
    }

    const description = input.description.trim();
    const amount = num(input.amount);
    if (!description) return { success: false, error: (await serverT())("production.errors.expenseDescriptionRequired") };
    if (amount <= 0) return { success: false, error: (await serverT())("production.errors.amountPositive") };

    const categoryId = isValidUuid(input.category_id || input.category || "")
      ? String(input.category_id || input.category)
      : null;
    const categoryName = String(input.category_name || input.category || "").trim();
    if (!categoryName && !categoryId) {
      return { success: false, error: (await serverT())("production.errors.expenseCategoryRequired") };
    }

    const resolvedCategoryName = categoryName || categoryId || "Digər";
    const categoryStorage = resolveProductionExpenseCategoryStorage(
      resolvedCategoryName,
      categoryId
    );
    const contractorLabel = input.contractor_name?.trim() || null;
    const expenseNotes = buildProductionExpenseNotes(description, contractorLabel, input.notes);
    const accountId = input.account_id?.trim() || null;
    const partyRef = parseProductionPartyRef(input.contractor_id);

    let financeTransactionId: string | null = null;
    if (accountId && isValidUuid(accountId)) {
      const posted = await postProductionExpenseCashTransaction(client, {
        accountId,
        amount,
        category: resolvedCategoryName,
        orderId,
        orderNo: order.order_no,
        description,
        notes: expenseNotes,
        expenseDate: input.expense_date,
      });
      if (!posted.ok) return { success: false, error: posted.error };
      financeTransactionId = posted.transactionId;
    }

    const inserted = await insertProductionExpenseRowWithCategoryFallback(admin, {
      production_order_id: orderId,
      category: categoryStorage,
      category_id: categoryId,
      title: description,
      description,
      amount,
      expense_date: input.expense_date,
      account_id: accountId,
      account_name: input.account_name,
      contractor_id: partyRef?.entityId || null,
      notes: expenseNotes,
      finance_expense_id: financeTransactionId,
      created_by: user.id,
      created_by_name: actorName(profile),
    }, await serverT());

    if (inserted.error || !inserted.data) {
      if (financeTransactionId) {
        await admin.from("transactions").delete().eq("id", financeTransactionId);
        await client.rpc("reconcile_account_balance_atomic", { p_account_id: accountId ?? undefined });
      }
      return { success: false, error: inserted.error || (await serverT())("production.errors.expenseNotAdded") };
    }

    if (financeTransactionId) {
      await client
        .from("transactions")
        .update({
          source_id: inserted.data.id,
          reference_id: inserted.data.id,
        } as never)
        .eq("id", financeTransactionId);

      await admin
        .from("production_expenses")
        .update({
          finance_transaction_id: financeTransactionId,
          is_posted_to_finance: true,
        } as never)
        .eq("id", inserted.data.id);
    }

    const bundle = await loadOrderBundle(admin, orderId);
    return { success: true, data: bundle || order };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function removeProductionExpenseAction(
  orderId: string,
  expenseId: string
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const { data: expense } = await admin
      .from("production_expenses")
      .select("id,finance_expense_id,finance_transaction_id,account_id,amount,description")
      .eq("id", expenseId)
      .eq("production_order_id", orderId)
      .maybeSingle();
    if (!expense) return { success: false, error: (await serverT())("production.errors.expenseNotFound") };

    const financeTransactionId =
      (expense as { finance_transaction_id?: string | null }).finance_transaction_id || null;
    const financeExpenseId = (expense as { finance_expense_id?: string | null }).finance_expense_id;
    const accountId = (expense as { account_id?: string | null }).account_id;

    const linkedTransactionId =
      (financeTransactionId && isValidUuid(financeTransactionId) ? financeTransactionId : null) ||
      (financeExpenseId && isValidUuid(financeExpenseId) ? financeExpenseId : null);

    if (linkedTransactionId) {
      const { data: linkedTx } = await admin
        .from("transactions")
        .select("id,account_id")
        .eq("id", linkedTransactionId)
        .maybeSingle();

      if (linkedTx?.id) {
        const { error: txDeleteError } = await admin.from("transactions").delete().eq("id", linkedTx.id);
        if (txDeleteError) return { success: false, error: txDeleteError.message };
        const txAccountId = (linkedTx.account_id as string | null) || accountId;
        if (txAccountId) {
          await admin.rpc("reconcile_account_balance_atomic", { p_account_id: txAccountId });
        }
      }
    }

    if (
      financeExpenseId &&
      isValidUuid(financeExpenseId) &&
      financeExpenseId !== financeTransactionId
    ) {
      await admin.from("expenses").delete().eq("id", financeExpenseId);
    }

    const { error } = await admin.from("production_expenses").delete().eq("id", expenseId);
    if (error) return { success: false, error: error.message };

    const updated = await loadOrderBundle(admin, orderId);
    return { success: true, data: updated || undefined };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function assignProductionContractorAction(
  orderId: string,
  input: { contractor_id?: string | null; contractor_name: string; notes?: string | null }
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const order = await loadOrderBundle(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (order.type !== "Custom" || order.custom_workflow !== "subcontractor") {
      return { success: false, error: (await serverT())("production.errors.contractorPercentOnly") };
    }
    if (!input.contractor_name.trim()) return { success: false, error: (await serverT())("production.errors.contractorNameRequired") };

    await admin.from("production_contractors").delete().eq("production_order_id", orderId);
    const fee = (order.total_project_price * DEFAULT_CONTRACTOR_COMMISSION) / 100;
    const { error } = await admin.from("production_contractors").insert([
      {
        production_order_id: orderId,
        contractor_name: input.contractor_name.trim(),
        commission_percentage: DEFAULT_CONTRACTOR_COMMISSION,
        calculated_fee: fee,
      },
    ]);
    if (error) return { success: false, error: error.message };

    const updated = await loadOrderBundle(admin, orderId);
    return { success: true, data: updated || undefined };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function saveProductionContractAction(
  orderId: string
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const order = await loadOrderBundle(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (order.type !== "Custom") {
      return { success: false, error: (await serverT())("production.errors.seriesSoldByRetailInvoice") };
    }

    const contractNo = resolveContractNumber(order) || createDocNo("PC");
    const contractDate = formatContractDateYmd(order.contract?.contract_date, order.created_at);
    const companyName = companyDisplayName(await getServerCompanyProfile(), PRODUCT_NAME);
    const terms = order.terms || defaultContractTermsAz(companyName);
    const projectScope = order.project_scope || order.notes || null;

    const contractSource = buildContractMappingSourceFromOrder(order, orderId, {
      contractNo,
      contractDate,
      terms,
      projectScope,
      projectName: order.project_name,
    });

    const written = await persistSanitizedContractRow(admin, {
      existingId: order.contract?.id || null,
      source: contractSource,
    }, await serverT());

    const payload = buildContractPayloadFromOrder(order, orderId, {
      contractNo,
      contractDate,
      terms,
      projectScope,
      projectName: order.project_name,
    });

    const syntheticOverrides = {
      contract_no: resolveContractNumber(payload) || resolveContractNumber(order) || contractNo,
      contract_date: formatContractDateYmd(payload.contract_date, contractDate),
      terms,
      project_scope: projectScope || undefined,
    };

    if (written.error) {
      if (
        isProductionContractsTableError({ message: written.error }) ||
        isMissingRelation({ message: written.error }) ||
        isProductionContractSchemaColumnError(written.error)
      ) {
        return {
          success: true,
          data: withPrintableProductionContract(
            {
              ...order,
              terms: syntheticOverrides.terms,
              project_scope: syntheticOverrides.project_scope || order.project_scope,
              contract: buildSyntheticProductionContract(order, syntheticOverrides, companyName),
            },
            companyName
          ),
        };
      }
      return { success: false, error: formatProductionDbError(written.error, await serverT()) };
    }

    const persistedContract = await selectProductionContractForOrder(admin, orderId);
    const updated = await loadOrderBundle(admin, orderId);
    const base = updated || order;

    if (num(base.advance_payment) > 0 && !base.advance_transaction_id) {
      const adv = await syncProductionAdvancePayment(admin, base);
      if (!adv.ok) return { success: false, error: adv.error || (await serverT())("production.errors.advanceNotRecorded") };
    }

    const afterAdvance = await loadOrderBundle(admin, orderId);
    const baseAfter = afterAdvance || base;
    const merged: ProductionOrder = {
      ...baseAfter,
      contract:
        persistedContract ||
        buildSyntheticProductionContract(order, syntheticOverrides, companyName),
    };

    return { success: true, data: withPrintableProductionContract(merged, companyName) };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export interface SaveBomInput {
  finished_product_id: string;
  name: string;
  notes?: string | null;
  items: {
    product_id: string;
    product_code?: string | null;
    product_name: string;
    warehouse_id?: string | null;
    warehouse_name?: string | null;
    quantity: number;
    unit?: string | null;
    unit_cost: number;
  }[];
}

export async function listProductionBomsAction(): Promise<ProductionActionResult<ProductionBom[]>> {
  const lookups = await fetchProductionLookupsAction();
  if (!lookups.success) return { success: false, error: lookups.error || "Failed" };
  if (!lookups.data) return { success: false, error: "Failed" };
  return { success: true, data: lookups.data.boms };
}

export async function saveProductionBomAction(
  input: SaveBomInput
): Promise<ProductionActionResult<ProductionBom>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    if (!input.finished_product_id) return { success: false, error: (await serverT())("production.errors.selectFinishedProduct") };
    if (!input.name.trim()) return { success: false, error: (await serverT())("production.errors.bomNameRequired") };
    if (!input.items.length) return { success: false, error: (await serverT())("production.errors.addRawMaterial") };

    const { data: existing } = await admin
      .from("production_boms")
      .select("id")
      .eq("finished_product_id", input.finished_product_id)
      .maybeSingle();

    let bomId = existing?.id as string | undefined;
    if (bomId) {
      const { error } = await admin
        .from("production_boms")
        .update({
          name: input.name.trim(),
          notes: input.notes?.trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", bomId);
      if (error) return { success: false, error: error.message };
      await admin.from("production_bom_items").delete().eq("bom_id", bomId);
    } else {
      const { data, error } = await admin
        .from("production_boms")
        .insert([
          {
            finished_product_id: input.finished_product_id,
            name: input.name.trim(),
            notes: input.notes?.trim() || null,
          },
        ])
        .select("id")
        .single();
      if (error || !data) return { success: false, error: error?.message || (await serverT())("production.errors.bomNotCreated") };
      bomId = data.id as string;
    }

    const rows = input.items.map((item) => ({
      bom_id: bomId,
      product_id: item.product_id,
      product_code: item.product_code || null,
      product_name: item.product_name,
      warehouse_id: item.warehouse_id || null,
      warehouse_name: item.warehouse_name || null,
      quantity: num(item.quantity),
      unit: item.unit || "Ədəd",
      unit_cost: num(item.unit_cost),
    }));
    const { error: itemsError } = await admin.from("production_bom_items").insert(rows);
    if (itemsError) return { success: false, error: itemsError.message };

    const { data: items } = await admin
      .from("production_bom_items")
      .select(BOM_ITEM_FIELDS)
      .eq("bom_id", bomId)
      .limit(2000);
    return {
      success: true,
      data: {
        id: bomId!,
        finished_product_id: input.finished_product_id,
        name: input.name.trim(),
        notes: input.notes?.trim() || null,
        items: ((items || []) as Record<string, unknown>[]).map(mapBomItem),
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function deleteProductionBomAction(bomId: string): Promise<ProductionActionResult> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const { error } = await admin.from("production_boms").delete().eq("id", bomId);
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

function mapPurchaseRequest(row: Record<string, unknown>): PurchaseRequest {
  return {
    id: String(row.id),
    request_no: String(row.request_no || ""),
    production_order_id: (row.production_order_id as string) || null,
    product_id: (row.product_id as string) || null,
    product_code: (row.product_code as string) || null,
    product_name: String(row.product_name || ""),
    warehouse_id: (row.warehouse_id as string) || null,
    quantity: num(row.quantity),
    unit: (row.unit as string) || null,
    status: (["pending", "ordered", "received", "fulfilled", "cancelled", "auto_triggered"].includes(String(row.status))
      ? String(row.status)
      : "pending") as PurchaseRequestStatus,
    purchase_id: (row.purchase_id as string) || null,
    notes: (row.notes as string) || null,
    created_at: (row.created_at as string) || null,
    source: row.source === "safety_stock" ? "safety_stock" : "production",
  };
}

async function cancelLinkedDraftPurchase(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  purchaseId: string | null | undefined
): Promise<void> {
  if (!purchaseId) return;
  await admin.from("purchases").update({ status: "cancelled" }).eq("id", purchaseId).eq("status", "draft");
}

async function cancelPendingPurchaseRequestsForProduct(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  orderId: string,
  productId: string | null | undefined
): Promise<void> {
  if (!productId) return;

  const { data: requests, error } = await admin
    .from("purchase_requests")
    .select("id, purchase_id, status")
    .eq("production_order_id", orderId)
    .eq("product_id", productId)
    .in("status", ["pending", "ordered"]);

  if (error && !isMissingRelation(error)) {
    throw new Error(error.message);
  }

  for (const request of (requests || []) as {
    id: string;
    purchase_id?: string | null;
    status?: string;
  }[]) {
    await admin
      .from("purchase_requests")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", request.id);
    await cancelLinkedDraftPurchase(admin, request.purchase_id);
  }
}

async function createPurchaseRequestInternal(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  input: {
    orderId: string;
    product: Pick<Product, "id" | "code" | "name" | "unit" | "buy_price">;
    warehouseId: string | null;
    quantity: number;
    userId: string;
    notes?: string | null;
  }
): Promise<void> {
  const unitPrice = Math.max(num(input.product.buy_price), 0);
  const addQty = num(input.quantity);
  if (addQty <= 0) return;

  let existingQuery = admin
    .from("purchase_requests")
    .select("id, quantity, purchase_id, status")
    .eq("production_order_id", input.orderId)
    .eq("product_id", input.product.id)
    .in("status", ["pending", "ordered"])
    .order("created_at", { ascending: true })
    .limit(1);

  if (input.warehouseId) {
    existingQuery = existingQuery.eq("warehouse_id", input.warehouseId);
  }

  const { data: existingRows } = await existingQuery;
  const existing = (existingRows || [])[0] as
    | { id: string; quantity?: number | null; purchase_id?: string | null }
    | undefined;

  if (existing?.id) {
    const nextQty = num(existing.quantity) + addQty;
    const lineTotal = Math.round(unitPrice * nextQty * 100) / 100;
    const totalAmount = lineTotal > 0 ? lineTotal : nextQty;
    await admin
      .from("purchase_requests")
      .update({
        quantity: nextQty,
        notes: input.notes || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id);

    if (existing.purchase_id) {
      const effectiveUnitPrice = unitPrice > 0 ? unitPrice : 1;
      const effectiveLineTotal = lineTotal > 0 ? lineTotal : nextQty * effectiveUnitPrice;
      await admin
        .from("purchase_items")
        .update({
          quantity: nextQty,
          unit_price: effectiveUnitPrice,
          total_price: effectiveLineTotal,
        })
        .eq("purchase_id", existing.purchase_id)
        .eq("product_id", input.product.id);
      // PURCHASE-UNIT: that quantity is in the product's unit, whatever unit the draft's line was given.
      await admin
        .from("purchase_items")
        .update({ stock_quantity: null, unit: input.product.unit || "Ədəd" })
        .eq("purchase_id", existing.purchase_id)
        .eq("product_id", input.product.id)
        .not("stock_quantity", "is", null);
      await admin
        .from("purchases")
        .update({
          total_amount: totalAmount,
          debt_amount: totalAmount,
        })
        .eq("id", existing.purchase_id)
        .eq("status", "draft");
    }
    return;
  }

  const requestNo = createDocNo("PR");
  const lineTotal = Math.round(unitPrice * addQty * 100) / 100;
  const totalAmount = lineTotal > 0 ? lineTotal : addQty;

  const { data: requestRow, error } = await admin
    .from("purchase_requests")
    .insert({
      request_no: requestNo,
      production_order_id: input.orderId,
      product_id: input.product.id,
      product_code: input.product.code,
      product_name: input.product.name,
      warehouse_id: input.warehouseId,
      quantity: input.quantity,
      unit: input.product.unit || "Ədəd",
      status: "pending",
      notes: input.notes || null,
      created_by: input.userId,
    })
    .select("id")
    .maybeSingle();

  if (error && !isMissingRelation(error)) {
    throw new Error(error.message);
  }
  if (!requestRow?.id) return;

  const invoiceNumber = generatePurchaseInvoiceNumber();
  const { data: purchase, error: purchaseError } = await admin
    .from("purchases")
    .insert({
      invoice_number: invoiceNumber,
      supplier_id: null,
      warehouse_id: input.warehouseId,
      doc_date: new Date().toISOString().slice(0, 10),
      total_amount: totalAmount,
      paid_amount: 0,
      debt_amount: totalAmount,
      status: "draft",
      notes: `İstehsalat satınalma tələbi: ${requestNo} (layihə ${input.orderId})`,
    })
    .select("id")
    .maybeSingle();

  if (purchaseError || !purchase?.id) {
    if (purchaseError && !isMissingRelation(purchaseError)) {
      throw new Error(purchaseError.message);
    }
    return;
  }

  const effectiveUnitPrice = unitPrice > 0 ? unitPrice : 1;
  const effectiveLineTotal = lineTotal > 0 ? lineTotal : input.quantity * effectiveUnitPrice;

  const { error: itemError } = await admin.from("purchase_items").insert({
    purchase_id: purchase.id,
    product_id: input.product.id,
    product_code: input.product.code,
    product_name: input.product.name,
    quantity: input.quantity,
    unit: input.product.unit || "Ədəd",
    unit_price: effectiveUnitPrice,
    total_price: effectiveLineTotal,
  });

  if (itemError && !isMissingRelation(itemError)) {
    throw new Error(itemError.message);
  }

  await admin
    .from("purchase_requests")
    .update({
      purchase_id: purchase.id,
      status: "ordered",
      updated_at: new Date().toISOString(),
    })
    .eq("id", requestRow.id);
}

export type WarehouseProductOption = WarehouseCatalogItem;

async function fetchPolywoodWarehouseProducts(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  warehouseId: string
): Promise<WarehouseProductOption[]> {
  return fetchPolywoodWarehouseCatalog(admin, warehouseId);
}

async function fetchStandardWarehouseProducts(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  warehouseId: string
): Promise<WarehouseProductOption[]> {
  return fetchStandardWarehouseCatalog(admin, warehouseId);
}

export async function fetchWarehouseProductsForProductionAction(
  warehouseId: string
): Promise<ProductionActionResult<WarehouseProductOption[]>> {
  try {
    await requirePermissionAction("can_view_production");
    if (!warehouseId.trim()) {
      return { success: true, data: [] };
    }

    const admin = await createSupabaseAdminClient();
    const { data: warehouse, error: warehouseError } = await admin
      .from("warehouses")
      .select("id, warehouse_type")
      .eq("id", warehouseId)
      .maybeSingle();

    if (warehouseError) return { success: false, error: warehouseError.message };
    if (!warehouse) return { success: false, error: (await serverT())("production.errors.warehouseNotFound") };

    const isPolywoodWarehouse =
      (warehouse as { warehouse_type?: string | null }).warehouse_type === POLYWOOD_WAREHOUSE_TYPE;

    const options = isPolywoodWarehouse
      ? await fetchPolywoodWarehouseProducts(admin, warehouseId)
      : await fetchStandardWarehouseProducts(admin, warehouseId);

    return { success: true, data: options };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function createPurchaseRequestAction(
  orderId: string,
  input: {
    product_id: string;
    warehouse_id?: string | null;
    quantity: number;
    notes?: string | null;
    product_name?: string | null;
    product_code?: string | null;
  }
): Promise<ProductionActionResult<PurchaseRequest[]>> {
  try {
    const { user } = await requireProductionIssuePermission();
    const admin = await createSupabaseAdminClient();
    const qty = num(input.quantity);
    if (qty <= 0) return { success: false, error: (await serverT())("production.errors.quantityPositive") };

    const resolved = await resolveProductionProduct(admin, {
      product_id: input.product_id,
      product_name: input.product_name,
      product_code: input.product_code,
      warehouse_id: input.warehouse_id,
    }, await serverT());
    if ("error" in resolved) {
      return { success: false, error: resolved.error };
    }
    const product = resolved.product;

    let requestQty = qty;
    if (input.warehouse_id) {
      const { data: warehouse } = await admin
        .from("warehouses")
        .select("warehouse_type")
        .eq("id", input.warehouse_id)
        .maybeSingle();

      const warehouseStock = await getWarehouseProductAvailableStock(admin, {
        warehouseId: input.warehouse_id,
        productId: product.id,
        globalStock: Number(product.stock) || 0,
        inventoryMode: product.inventory_mode,
        warehouseType: (warehouse as { warehouse_type?: string | null } | null)?.warehouse_type ?? null,
      });

      const workflow = computeMaterialWorkflow(qty, warehouseStock);
      if (workflow.deficit <= 0) {
        return {
          success: false,
          error: (await serverT())("production.errors.enoughStock", { available: workflow.currentStock, requested: qty }),
        };
      }
      requestQty = workflow.deficit;
    }

    await createPurchaseRequestInternal(admin, {
      orderId,
      product,
      warehouseId: input.warehouse_id || null,
      quantity: requestQty,
      userId: user.id,
      notes: input.notes || null,
    });

    const listed = await listPurchaseRequestsAction(orderId);
    if (!listed.success) return listed;
    return { success: true, data: listed.data || [] };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function cancelPurchaseRequestAction(
  orderId: string,
  requestId: string
): Promise<ProductionActionResult<PurchaseRequest[]>> {
  try {
    await requireProductionIssuePermission();
    const admin = await createSupabaseAdminClient();

    const { data: request, error } = await admin
      .from("purchase_requests")
      .select("id, production_order_id, purchase_id, status")
      .eq("id", requestId)
      .maybeSingle();

    if (error) return { success: false, error: error.message };
    if (!request || String(request.production_order_id) !== orderId) {
      return { success: false, error: (await serverT())("production.errors.purchaseRequestNotFound") };
    }

    const status = String(request.status || "");
    if (status === "cancelled") {
      return { success: false, error: (await serverT())("production.errors.purchaseRequestCancelled") };
    }
    if (status === "received" || status === "fulfilled") {
      return { success: false, error: (await serverT())("production.errors.purchaseRequestDone") };
    }

    const { error: updateError } = await admin
      .from("purchase_requests")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", requestId);

    if (updateError) return { success: false, error: updateError.message };

    await cancelLinkedDraftPurchase(
      admin,
      (request as { purchase_id?: string | null }).purchase_id
    );

    return listPurchaseRequestsAction(orderId);
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function listPurchaseRequestsAction(
  orderId: string
): Promise<ProductionActionResult<PurchaseRequest[]>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin
      .from("purchase_requests")
      .select("*")
      .eq("production_order_id", orderId)
      .order("created_at", { ascending: false });
    if (error) {
      if (isMissingRelation(error)) return { success: true, data: [] };
      return { success: false, error: error.message };
    }
    return {
      success: true,
      data: ((data || []) as Record<string, unknown>[])
        .map(mapPurchaseRequest)
        .filter((row) => row.status !== "cancelled"),
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export interface UpdateProductionLogisticsInput {
  expected_delivery_date?: string | null;
  shipping_date?: string | null;
  installation_start_date?: string | null;
  installer_id?: string | null;
  ousta_id?: string | null;
  shipping_cost?: number;
  installation_cost?: number;
  shipping_paid_by_customer?: boolean;
  installation_paid_by_customer?: boolean;
  installation_address?: string | null;
  installation_floor?: string | null;
  has_elevator?: boolean | null;
  installation_difficulty_notes?: string | null;
}

export async function updateProductionLogisticsAction(
  orderId: string,
  input: UpdateProductionLogisticsInput
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const order = await loadOrderBundle(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };

    const shippingCost = input.shipping_cost !== undefined ? num(input.shipping_cost) : order.shipping_cost || 0;
    const installationCost =
      input.installation_cost !== undefined ? num(input.installation_cost) : order.installation_cost || 0;

    const { error } = await mutateOmittingMissingColumns(
      async (payload) => {
        const result = await updateProductionOrders(admin, payload).eq("id", orderId).select("id").maybeSingle();
        return { data: result.data, error: result.error };
      },
      {
        expected_delivery_date:
          input.expected_delivery_date === undefined
            ? order.expected_delivery_date
            : input.expected_delivery_date,
        shipping_date: input.shipping_date === undefined ? order.shipping_date : input.shipping_date,
        installation_start_date:
          input.installation_start_date === undefined
            ? order.installation_start_date
            : input.installation_start_date,
        installer_id:
          input.installer_id === undefined
            ? order.installer_id
            : input.installer_id || input.ousta_id || null,
        ousta_id:
          input.ousta_id === undefined
            ? order.ousta_id
            : input.ousta_id || input.installer_id || null,
        shipping_cost: shippingCost,
        installation_cost: installationCost,
        shipping_paid_by_customer:
          input.shipping_paid_by_customer ?? order.shipping_paid_by_customer ?? false,
        installation_paid_by_customer:
          input.installation_paid_by_customer ?? order.installation_paid_by_customer ?? false,
        installation_address:
          input.installation_address === undefined
            ? order.installation_address
            : input.installation_address?.trim() || null,
        installation_floor:
          input.installation_floor === undefined
            ? order.installation_floor
            : input.installation_floor?.trim() || null,
        has_elevator:
          input.has_elevator === undefined ? order.has_elevator : input.has_elevator,
        installation_difficulty_notes:
          input.installation_difficulty_notes === undefined
            ? order.installation_difficulty_notes
            : input.installation_difficulty_notes?.trim() || null,
        updated_at: new Date().toISOString(),
      }
    );

    // mutateOmittingMissingColumns returns the message itself; error.message was always undefined.
    if (error) return { success: false, error };

    const companyPaysShipping =
      shippingCost > 0 && !(input.shipping_paid_by_customer ?? order.shipping_paid_by_customer);
    const companyPaysInstall =
      installationCost > 0 &&
      !(input.installation_paid_by_customer ?? order.installation_paid_by_customer);

    if (companyPaysShipping) {
      await addProductionExpenseAction(orderId, {
        category: "delivery",
        description: `Çatdırılma xərci — ${order.order_no}`,
        amount: shippingCost,
        account_id: order.advance_account_id || undefined,
        expense_date: input.shipping_date || new Date().toISOString().slice(0, 10),
      });
    }

    if (companyPaysInstall) {
      await addProductionExpenseAction(orderId, {
        category: "installation",
        description: `Quraşdırma xərci — ${order.order_no}`,
        amount: installationCost,
        account_id: order.advance_account_id || undefined,
        expense_date: input.installation_start_date || new Date().toISOString().slice(0, 10),
      });
    }

    const updated = await loadOrderBundle(admin, orderId);
    return { success: true, data: updated || undefined };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function recordProductionCustomerPaymentAction(
  orderId: string,
  input: { accountId: string; amount: number }
): Promise<ProductionActionResult<ProductionOrder>> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const order = await loadOrderBundle(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (!input.accountId?.trim()) {
      return { success: false, error: (await serverT())("production.errors.paymentAccountRequired") };
    }
    if (num(input.amount) <= 0) {
      return { success: false, error: (await serverT())("production.errors.paymentAmountPositive") };
    }

    const posted = await recordProductionAdvancePayment(admin, {
      orderId,
      accountId: input.accountId.trim(),
      amount: num(input.amount),
      idempotencyKey: `${productionAdvanceIdempotencyKey(orderId)}:${Date.now()}`,
    });
    if (!posted.ok) return { success: false, error: posted.error };

    const newAdvance = num(order.advance_payment) + num(input.amount);
    await updateProductionOrderAction(orderId, {
      advance_payment: newAdvance,
      advance_account_id: input.accountId.trim(),
    });

    const updated = await loadOrderBundle(admin, orderId);
    return { success: true, data: updated || undefined };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function deleteProductionOrderAction(
  orderId: string
): Promise<ProductionActionResult> {
  try {
    await requirePermissionAction("can_manage_production");
    const admin = await createSupabaseAdminClient();
    const order = await loadOrderBundle(admin, orderId);
    if (!order) return { success: false, error: (await serverT())("production.errors.documentNotFound") };
    if (order.status === "Delivered" && order.sale_id) {
      return {
        success: false,
        error: (await serverT())("production.errors.deliveredInvoicedNoDelete"),
      };
    }

    for (const material of order.materials) {
      if (!material.issued || !material.product_id) continue;
      if (material.inventory_mode === POLYWOOD_INVENTORY_MODE) continue;
      const restored = await returnIssuedMaterialStock(admin, material.id);
      if (!restored.ok) {
        return {
          success: false,
          error: (await serverT())("production.errors.stockNotRestored", { name: material.product_name, error: String(restored.error) }),
        };
      }
    }

    const { error } = await admin.from("production_orders").delete().eq("id", orderId);
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}
