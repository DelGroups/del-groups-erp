"use client";

import { createContext, useContext } from "react";

const PiecesGeneralContext = createContext(false);

/** Carries PIECES_GENERAL (server env) to the forms. */
export function PiecesGeneralProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <PiecesGeneralContext.Provider value={enabled}>{children}</PiecesGeneralContext.Provider>;
}

export function usePiecesGeneral(): boolean {
  return useContext(PiecesGeneralContext);
}
