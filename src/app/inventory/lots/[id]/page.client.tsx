"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const LotCardScreen = dynamic(() => import("@/modules/inventory/pages").then((m) => m.LotCardScreen), { ssr: false });

export default function LotCardPage({ id }: { id: string }) {
  return <LotCardScreen id={id} />;
}
