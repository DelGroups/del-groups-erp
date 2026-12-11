"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { ProductUnit, ProductUnitsMap } from "@/lib/products/productUnits";

const PAGE = 1000;

function toUnit(row: { unit: string; factor: number; for_purchase: boolean; for_sale: boolean }): ProductUnit {
  return { unit: row.unit, factor: Number(row.factor), forPurchase: row.for_purchase, forSale: row.for_sale };
}

/**
 * The extra units of every product (PRODUCT-UNITS). null until they are read, and where the database does not have
 * them yet (20270103100000_product_units.sql): the forms then keep the old unit choices.
 */
export function useProductUnits(): ProductUnitsMap | null {
  const [map, setMap] = useState<ProductUnitsMap | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const next = new Map<string, ProductUnit[]>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase.from("product_units").select("product_id, unit, factor, for_purchase, for_sale").order("id").range(from, from + PAGE - 1);
        if (!alive || error) return;
        for (const row of data ?? []) next.set(row.product_id, [...(next.get(row.product_id) ?? []), toUnit(row)]);
        if ((data ?? []).length < PAGE) break;
      }
      setMap(next);
    })();
    return () => {
      alive = false;
    };
  }, []);
  return map;
}

/** One product's extra units; null when the database does not have them yet. */
export async function fetchProductUnits(productId: string | null): Promise<ProductUnit[] | null> {
  const query = supabase.from("product_units").select("unit, factor, for_purchase, for_sale");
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
      units.map((u) => ({ product_id: productId, unit: u.unit, factor: u.factor, for_purchase: u.forPurchase, for_sale: u.forSale })),
      { onConflict: "product_id,unit" }
    );
    if (error) return error.message;
  }
  return null;
}
