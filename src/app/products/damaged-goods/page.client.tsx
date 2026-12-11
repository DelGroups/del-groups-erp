"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const DamagedGoodsScreen = dynamic(() => import("@/modules/inventory/pages").then((m) => m.DamagedGoodsScreen), { ssr: false });

export default function DamagedGoodsPage() {
  return <DamagedGoodsScreen />;
}
