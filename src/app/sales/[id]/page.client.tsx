"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const SaleFormScreen = dynamic(() => import("@/modules/sales/pages").then((m) => m.SaleFormScreen), { ssr: false });

export default function SaleFormPage({ id }: { id: string }) {
  return <SaleFormScreen id={id} />;
}
