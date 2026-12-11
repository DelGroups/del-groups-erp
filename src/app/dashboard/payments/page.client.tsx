"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const PaymentsScreen = dynamic(() => import("@/modules/accounting/pages").then((m) => m.PaymentsScreen), { ssr: false });

export default function PaymentsPage() {
  return <PaymentsScreen />;
}
