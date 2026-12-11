"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const InitialBalanceScreen = dynamic(() => import("@/modules/inventory/pages").then((m) => m.InitialBalanceScreen), { ssr: false });

export default function InitialBalancePage() {
  return <InitialBalanceScreen />;
}
