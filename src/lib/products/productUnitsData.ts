"use client";

import { useCallback, useSyncExternalStore } from "react";
import { supabase } from "@/lib/supabase";
import type { ProductUnit, ProductUnitsMap } from "@/lib/products/productUnits";
import { addProductUnitToStore, productUnitsSnapshot, subscribeProductUnits } from "@/lib/products/productUnitsStore";

const PAGE = 1000;

type UnitRow = { unit: string; factor: number; for_purchase: boolean; for_sale: boolean; sale_price?: number | null; purchase_price?: number | null; is_approx?: boolean };

/** The prices and is_approx come with 20270105100000_pieces_general.sql; before it they are simply not there. */
function toUnit(row: UnitRow): ProductUnit {
  return {
    unit: row.unit,
    factor: Number(row.factor),
    forPurchase: row.for_purchase,
    forSale: row.for_sale,
    ...(Number(row.sale_price) > 0 ? { salePrice: Number(row.sale_price) } : {}),
    ...(Number(row.purchase_price) > 0 ? { purchasePrice: Number(row.purchase_price) } : {}),
    ...(row.is_approx ? { approx: true } : {}),
  };
}

const toRow = (productId: string, u: ProductUnit) => ({
  product_id: productId,
  unit: u.unit,
  factor: u.factor,
  for_purchase: u.forPurchase,
  for_sale: u.forSale,
  ...(u.salePrice === undefined ? {} : { sale_price: u.salePrice, purchase_price: u.purchasePrice ?? null, is_approx: u.approx === true }),
});

async function readProductUnits(): Promise<ProductUnitsMap | null> {
  const next = new Map<string, ProductUnit[]>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("product_units").select("*").order("id").range(from, from + PAGE - 1);
    if (error) return null;
    for (const row of data ?? []) next.set(row.product_id, [...(next.get(row.product_id) ?? []), toUnit(row)]);
    if ((data ?? []).length < PAGE) return next;
  }
}

/**
 * The extra units of every product (PRODUCT-UNITS). null until they are read, and where the database does not have
 * them yet (20270103100000_product_units.sql): the forms then keep the old unit choices.
 */
export function useProductUnits(): ProductUnitsMap | null {
  const subscribe = useCallback((listener: () => void) => subscribeProductUnits(listener, readProductUnits), []);
  return useSyncExternalStore(subscribe, productUnitsSnapshot, () => null);
}

/** Adds one unit to a product (the "+ New unit" of a document line). Returns the error text, or null. */
export async function addProductUnit(productId: string, unit: ProductUnit): Promise<string | null> {
  const { error } = await supabase
    .from("product_units")
    .insert(toRow(productId, unit));
  if (error) return error.message;
  addProductUnitToStore(productId, unit);
  return null;
}

/** One product's extra units; null when the database does not have them yet. */
export async function fetchProductUnits(productId: string | null): Promise<ProductUnit[] | null> {
  const query = supabase.from("product_units").select("*");
  const { data, error } = await (productId ? query.eq("product_id", productId).order("created_at") : query.limit(1));
  if (error) return null;
  return productId ? (data ?? []).map(toUnit) : [];
}

/** Stores the product's units: the given ones, and no others. Returns the error text, or null. */
export async function saveProductUnits(productId: string, units: readonly ProductUnit[]): Promise<string | null> {
  const before = await supabase.from("product_units").select("id, unit").eq("product_id", productId);
  if (before.error) return before.error.message;
  const gone = (before.data ?? []).filter((row) => !units.some((u) => u.unit === row.unit)).map((row) => row.id);
  if (gone.length) {
    const { error } = await supabase.from("product_units").delete().in("id", gone);
    if (error) return error.message;
  }
  if (units.length) {
    const { error } = await supabase.from("product_units").upsert(
      units.map((u) => toRow(productId, u)),
      { onConflict: "product_id,unit" }
    );
    if (error) return error.message;
  }
  return null;
}
