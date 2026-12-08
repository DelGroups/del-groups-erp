"use client";

import React, { createContext, useCallback, useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { indexPartyBalances, mapPartyBalanceRow, shownBalance, type PartyBalanceIndex, type PartyBalanceRow } from "@/lib/partners/partyBalances";

const PartyBalancesContext = createContext(false);

/** Carries PARTY_BALANCES (server env, PARTY-8) to the customer and supplier lists. */
export function PartyBalancesProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <PartyBalancesContext.Provider value={enabled}>{children}</PartyBalancesContext.Provider>;
}

export function usePartyBalancesEnabled(): boolean {
  return useContext(PartyBalancesContext);
}

/**
 * PARTY-8: balances from the partner ledger (public.party_balances). While PARTY_BALANCES is off, or before the
 * ledger answers, the lists keep their stored balance.
 */
export function usePartyBalances() {
  const enabled = usePartyBalancesEnabled();
  const query = useQuery({
    queryKey: ["party_balances"],
    enabled,
    staleTime: 30_000,
    queryFn: async (): Promise<PartyBalanceIndex> => {
      const { data, error } = await supabase.rpc("party_balances", {});
      if (error) throw new Error(error.message);
      const rows = ((data as Record<string, unknown>[] | null) ?? [])
        .map(mapPartyBalanceRow)
        .filter((row): row is PartyBalanceRow => row !== null);
      return indexPartyBalances(rows);
    },
  });
  const index = enabled ? (query.data ?? null) : null;
  const customerBalance = useCallback((id: string, stored: number | null | undefined) => shownBalance(index, "receivable", id, stored), [index]);
  const supplierBalance = useCallback((id: string, stored: number | null | undefined) => shownBalance(index, "payable", id, stored), [index]);
  return { enabled, fromLedger: index !== null, customerBalance, supplierBalance };
}
