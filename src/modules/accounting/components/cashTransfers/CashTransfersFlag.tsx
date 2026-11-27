"use client";

import React, { createContext, useContext } from "react";

const CashTransfersContext = createContext(false);

/** Carries CASH_TRANSFERS (server env, TR-1) to the cash and bank screens. */
export function CashTransfersProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <CashTransfersContext.Provider value={enabled}>{children}</CashTransfersContext.Provider>;
}

/** CASH_TRANSFERS is on; the buttons also check can_manage_finance, the database checks again. */
export function useCashTransfersFlag(): boolean {
  return useContext(CashTransfersContext);
}
