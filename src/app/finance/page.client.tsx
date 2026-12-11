"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const FinanceLedgerScreen = dynamic(() => import("@/modules/accounting/pages").then((m) => m.FinanceLedgerScreen), { ssr: false });

export default function FinanceLedgerPage() {
  return <FinanceLedgerScreen />;
}
