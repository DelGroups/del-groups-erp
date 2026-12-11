/**
 * UNITS-CUT: a product cut by length (cable, pipe, hose, plywood) may also be sold in units of its own on top of
 * metres, its whole one and m²: 1 Rulon = 100 m, 1 Bağlama = 25 m. The unit is a row of product_units whose factor is
 * in metres; a line in it is a metre line of quantity × factor metres, so stock, cuts and the cost go as for metres.
 * Area products keep their m² and whole ones only (a cut there needs both sides).
 */
import { cutModeOf, fullUnitName, measureUnit, type CutProduct } from "@/lib/pieces/cutProduct";
import { extraUnit, sameUnit, type ProductUnit, type ProductUnitsMap } from "@/lib/products/productUnits";

/** Whether the product may have such units. */
export function cutUnitsAllowed(product: CutProduct | null | undefined): boolean {
  return cutModeOf(product) === "length";
}

/** The units every cut product already has: metres, its whole one, m². */
export function cutOwnUnits(product: CutProduct | null | undefined): string[] {
  return [measureUnit(product), fullUnitName(product), "m²"];
}

/** Its extra units, or undefined when it may have none (or the units are not installed: map null). */
export function cutUnitsOf(product: (CutProduct & { id?: string }) | null | undefined, map: ProductUnitsMap | null): readonly ProductUnit[] | undefined {
  return map && product?.id && cutUnitsAllowed(product) ? (map.get(product.id) ?? []).filter((u) => !cutOwnUnits(product).some((own) => sameUnit(own, u.unit))) : undefined;
}

/** The line's unit when it is one of those extra units. */
export function cutExtraUnit(product: CutProduct | null | undefined, units: readonly ProductUnit[] | undefined, unit: string | null | undefined): ProductUnit | undefined {
  if (!units?.length || !cutUnitsAllowed(product) || cutOwnUnits(product).some((own) => sameUnit(own, unit))) return undefined;
  const found = extraUnit(units, unit);
  return found && found.factor > 0 ? found : undefined;
}

/** How many metres `quantity` of that unit is. */
export function cutUnitMetres(unit: Pick<ProductUnit, "factor">, quantity: number): number {
  return Math.round((Number(quantity) || 0) * unit.factor * 1000) / 1000;
}
