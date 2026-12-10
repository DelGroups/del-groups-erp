"use client";

import React, { createContext, useContext } from "react";

const MultiCurrencyContext = createContext(false);

/** Carries MULTI_CURRENCY (server env, CUR-1) to the account forms, lookups and the settings menu. */
export function MultiCurrencyProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <MultiCurrencyContext.Provider value={enabled}>{children}</MultiCurrencyContext.Provider>;
}

export function useMultiCurrency(): boolean {
  return useContext(MultiCurrencyContext);
}
