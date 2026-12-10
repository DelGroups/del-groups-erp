"use client";

import React, { createContext, useContext } from "react";

const PartyDocumentsContext = createContext(false);

/** Carries PARTY_DOCUMENTS (server env, PARTY-9) to the e-Qaimə and invoice file downloads. */
export function PartyDocumentsProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <PartyDocumentsContext.Provider value={enabled}>{children}</PartyDocumentsContext.Provider>;
}

export function usePartyDocuments(): boolean {
  return useContext(PartyDocumentsContext);
}
