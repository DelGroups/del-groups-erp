"use client";

import React, { createContext, useContext } from "react";

const CostCentersContext = createContext(false);

/** Carries COST_CENTERS (server env, CC-1) to the settings menu. */
export function CostCentersProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <CostCentersContext.Provider value={enabled}>{children}</CostCentersContext.Provider>;
}

export function useCostCentersFlag(): boolean {
  return useContext(CostCentersContext);
}
