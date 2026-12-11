"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const CashBankScreen = dynamic(() => import("@/modules/accounting/pages").then((m) => m.CashBankScreen), { ssr: false });

export default function CashBankPage() {
  return <CashBankScreen />;
}
