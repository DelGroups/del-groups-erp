"use client";

import React, { createContext, useContext } from "react";

const CoaSettingsContext = createContext(false);

/** Carries COA_SETTINGS (server env, COA-4) to the settings menu. */
export function CoaSettingsProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <CoaSettingsContext.Provider value={enabled}>{children}</CoaSettingsContext.Provider>;
}

export function useCoaSettingsFlag(): boolean {
  return useContext(CoaSettingsContext);
}
