import { IMPORT_UNITS } from "@/lib/products/productPriceUnits";

/** One spelling per unit, to compare them ("Kvadrat Metr" is "m²"). */
export function unitKey(unit: string | null | undefined): string {
  const u = (unit ?? "").trim().toLocaleLowerCase("az");
  return u === "kvadrat metr" ? "m²" : u;
}

/** The unit choices of a line: its own unit, the product's, then the usual ones, without repeats. */
export function unitChoices(productUnit: string | null | undefined, current: string | null | undefined): string[] {
  const seen = new Set<string>();
  return [current, productUnit, ...IMPORT_UNITS].flatMap((u) => {
    const text = (u ?? "").trim();
    if (!text || seen.has(unitKey(text))) return [];
    seen.add(unitKey(text));
    return [text];
  });
}
