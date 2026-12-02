"use client";

import React, { createContext, useContext } from "react";

const OwnerFundsContext = createContext(false);

/** Carries OWNER_FUNDS (server env, OWN-1) to the menu. */
export function OwnerFundsProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <OwnerFundsContext.Provider value={enabled}>{children}</OwnerFundsContext.Provider>;
}

export function useOwnerFundsFlag(): boolean {
  return useContext(OwnerFundsContext);
}
