"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchProductsCatalog } from "@/lib/products/api";
import { fetchPieceSummariesAllWarehouses, fetchPolywoodSummariesByWarehouse } from "@/lib/polywood/inventory";
import { POLYWOOD_WAREHOUSE_TYPE } from "@/lib/polywood/constants";
import { queryKeys } from "@/lib/query/keys";

export function useProductsCatalog() {
  return useQuery({
    queryKey: queryKeys.products.catalog,
    queryFn: fetchProductsCatalog,
    staleTime: 0,
  });
}

/** Call after create/update/delete so the products list shows fresh data on return. */
export function useInvalidateProductsCatalog() {
  const queryClient = useQueryClient();

  return useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.products.catalog });
  }, [queryClient]);
}

export function usePolywoodSummaries(warehouseId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.products.polywoodSummaries(warehouseId || "none"),
    queryFn: async () => {
      if (!warehouseId) return new Map();
      return fetchPolywoodSummariesByWarehouse(warehouseId);
    },
    enabled: Boolean(warehouseId),
    staleTime: 30_000,
  });
}

/** Cut products' pieces in every warehouse, one summary per product: the Products list's stock column. */
export function useAllPieceSummaries() {
  return useQuery({
    queryKey: queryKeys.products.polywoodSummaries("all"),
    queryFn: fetchPieceSummariesAllWarehouses,
    staleTime: 30_000,
  });
}

export function usePolywoodWarehouseId(warehouses: { id: string; warehouse_type?: string | null }[]) {
  return warehouses.find((row) => row.warehouse_type === POLYWOOD_WAREHOUSE_TYPE)?.id ?? null;
}
