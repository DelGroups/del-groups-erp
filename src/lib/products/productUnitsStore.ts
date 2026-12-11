import type { ProductUnit, ProductUnitsMap } from "@/lib/products/productUnits";

/**
 * The extra units of every product, shared by all the forms and cells that show them: read once, and again when
 * an older copy is opened. A unit saved from a document line is added to it, so every open line has it at once.
 */
const STALE_MS = 30_000;

let current: ProductUnitsMap | null = null;
let readAt = 0;
let reading = false;
const listeners = new Set<() => void>();

function publish(next: ProductUnitsMap) {
  current = next;
  for (const listener of listeners) listener();
}

export function productUnitsSnapshot(): ProductUnitsMap | null {
  return current;
}

export function subscribeProductUnits(listener: () => void, read: () => Promise<ProductUnitsMap | null>): () => void {
  listeners.add(listener);
  if (!reading && Date.now() - readAt > STALE_MS) {
    reading = true;
    void read()
      .then((next) => {
        if (!next) return;
        readAt = Date.now();
        publish(next);
      })
      .catch(() => undefined)
      .finally(() => {
        reading = false;
      });
  }
  return () => {
    listeners.delete(listener);
  };
}

/** The map with one unit of one product added or replaced. */
export function withProductUnit(map: ProductUnitsMap | null, productId: string, unit: ProductUnit): ProductUnitsMap {
  const next = new Map(map ?? []);
  next.set(productId, [...(next.get(productId) ?? []).filter((u) => u.unit !== unit.unit), unit]);
  return next;
}

export function addProductUnitToStore(productId: string, unit: ProductUnit) {
  publish(withProductUnit(current, productId, unit));
}
