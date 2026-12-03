import type { Tables } from "@/types/supabase.generated";
import type { Customer, PriceTier } from "@/types/database.types";
import type { EntityType } from "@/lib/customers/entityType";

const PRICE_TIERS: readonly PriceTier[] = ["retail", "wholesale", "distributor"];

export function asEntityType(value: unknown): EntityType | null {
  return value === "legal" || value === "physical" ? value : null;
}

export function asPriceTier(value: unknown): PriceTier | null {
  return PRICE_TIERS.find((tier) => tier === value) ?? null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A customers row as the UI's Customer (text columns with fixed values narrowed, unknown ones dropped to null). */
export function customerFromRow(row: Tables<"customers">): Customer {
  return {
    ...row,
    entity_type: asEntityType(row.entity_type),
    default_price_tier: asPriceTier(row.default_price_tier),
    custom_fields: asRecord(row.custom_fields),
  };
}
