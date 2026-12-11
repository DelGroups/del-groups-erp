"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const InventoryCountsScreen = dynamic(() => import("@/modules/inventory/pages").then((m) => m.InventoryCountsScreen), { ssr: false });

export default function InventoryCountsPage() {
  return <InventoryCountsScreen />;
}
