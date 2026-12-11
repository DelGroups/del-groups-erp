"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const PurchasesScreen = dynamic(() => import("@/modules/purchases/pages").then((m) => m.PurchasesScreen), { ssr: false });

export default function PurchasesPage() {
  return <PurchasesScreen />;
}
