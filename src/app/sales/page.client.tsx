"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const SalesScreen = dynamic(() => import("@/modules/sales/pages").then((m) => m.SalesScreen), { ssr: false });

export default function SalesPage() {
  return <SalesScreen />;
}
