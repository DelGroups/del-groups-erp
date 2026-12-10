"use client";

import React, { createContext, useContext } from "react";

const PartyScreenContext = createContext(false);

/** Carries PARTY_SCREEN (server env, party plan row 9) to the menu. */
export function PartyScreenProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <PartyScreenContext.Provider value={enabled}>{children}</PartyScreenContext.Provider>;
}

export function usePartyScreen(): boolean {
  return useContext(PartyScreenContext);
}
