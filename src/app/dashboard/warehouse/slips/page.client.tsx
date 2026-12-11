"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const WarehouseSlipsScreen = dynamic(() => import("@/modules/inventory/pages").then((m) => m.WarehouseSlipsScreen), { ssr: false });

export default function WarehouseSlipsPage() {
  return <WarehouseSlipsScreen />;
}
