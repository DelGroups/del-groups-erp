"use client";

import React, { createContext, useContext } from "react";

const StockTransfersV2Context = createContext(false);

/** Carries STOCK_TRANSFERS_V2 (server env, STK-1) to the transfer screens and the menu. */
export function StockTransfersV2Provider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <StockTransfersV2Context.Provider value={enabled}>{children}</StockTransfersV2Context.Provider>;
}

export function useStockTransfersV2(): boolean {
  return useContext(StockTransfersV2Context);
}
