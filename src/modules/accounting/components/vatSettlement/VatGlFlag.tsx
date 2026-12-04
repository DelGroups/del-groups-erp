"use client";

import React, { createContext, useContext } from "react";

const VatGlContext = createContext(false);

/** Carries VAT_GL (server env, VAT-1) to the menu: the /finance/vat link shows only while it is on. */
export function VatGlProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <VatGlContext.Provider value={enabled}>{children}</VatGlContext.Provider>;
}

export function useVatGlFlag(): boolean {
  return useContext(VatGlContext);
}
