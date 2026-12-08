"use client";

import React, { createContext, useContext } from "react";

const PartyLookupContext = createContext(false);

/** Carries PARTY_LOOKUP (server env, PARTY-7) to every customer / supplier lookup. */
export function PartyLookupProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <PartyLookupContext.Provider value={enabled}>{children}</PartyLookupContext.Provider>;
}

export function usePartyLookupEnabled(): boolean {
  return useContext(PartyLookupContext);
}
