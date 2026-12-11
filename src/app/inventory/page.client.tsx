"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const InventoryStockScreen = dynamic(() => import("@/modules/inventory/pages").then((m) => m.InventoryStockScreen), { ssr: false });

export default function InventoryStockPage() {
  return <InventoryStockScreen />;
}
