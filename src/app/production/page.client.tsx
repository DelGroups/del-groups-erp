"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const ProductionScreen = dynamic(() => import("@/modules/production/pages").then((m) => m.ProductionScreen), { ssr: false });

export default function ProductionPage() {
  return <ProductionScreen />;
}
