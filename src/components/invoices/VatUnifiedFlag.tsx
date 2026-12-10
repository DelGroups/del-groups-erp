"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

const VatUnifiedContext = createContext(false);

/** Carries VAT_UNIFIED (server env, VAT-U1) to the sales invoice forms. */
export function VatUnifiedProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <VatUnifiedContext.Provider value={enabled}>{children}</VatUnifiedContext.Provider>;
}

/** VAT_UNIFIED is on (VAT-U3: prints, files and lists show no official/unofficial choice). */
export function useVatUnifiedOn(): boolean {
  return useContext(VatUnifiedContext);
}

export interface VatUnifiedState {
  /** VAT_UNIFIED is on: no official switch, VAT per line inside the price. */
  on: boolean;
  /** The company VAT rate the database uses (18, or 0 for a company outside VAT). */
  rate: number;
  /** Prices are entered with VAT included (company default; false until the database answers). */
  priceIncludesVat: boolean;
  /** Supplier prices on purchases are entered with VAT included (company default true, VAT-U2). */
  purchasePriceIncludesVat: boolean;
  /** The user may set a line's VAT to 0 (can_change_vat; admins always). */
  canChangeVat: boolean;
  loading: boolean;
}

/**
 * VAT_UNIFIED and what the database says about it (vat_unified_settings()): rate, price mode and whether the
 * user may lower VAT. fallbackRate is used until the answer arrives (the form's tax settings).
 */
export function useVatUnified(fallbackRate: number): VatUnifiedState {
  const on = useContext(VatUnifiedContext);
  const [settings, setSettings] = useState<{
    rate: number;
    priceIncludesVat: boolean;
    purchasePriceIncludesVat: boolean;
    canChangeVat: boolean;
  } | null>(null);

  useEffect(() => {
    if (!on) return;
    let alive = true;
    void (async () => {
      const { data, error } = await supabase.rpc("vat_unified_settings");
      if (!alive || error || !data || typeof data !== "object") return;
      const d = data as Record<string, unknown>;
      setSettings({
        rate: Number(d.rate) || 0,
        priceIncludesVat: d.price_includes_vat !== false,
        purchasePriceIncludesVat: d.purchase_price_includes_vat !== false,
        canChangeVat: d.can_change_vat === true,
      });
    })();
    return () => {
      alive = false;
    };
  }, [on]);

  return {
    on,
    rate: settings?.rate ?? fallbackRate,
    priceIncludesVat: settings?.priceIncludesVat ?? false,
    purchasePriceIncludesVat: settings?.purchasePriceIncludesVat ?? false,
    canChangeVat: settings?.canChangeVat ?? false,
    loading: on && settings === null,
  };
}
