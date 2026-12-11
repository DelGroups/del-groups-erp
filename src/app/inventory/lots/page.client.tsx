"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const LotsScreen = dynamic(() => import("@/modules/inventory/pages").then((m) => m.LotsScreen), { ssr: false });

export default function LotsPage({ productId }: { productId: string | null }) {
  return <LotsScreen productId={productId} />;
}
