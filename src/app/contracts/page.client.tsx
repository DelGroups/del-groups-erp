"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const ContractsScreen = dynamic(() => import("@/modules/contracts/pages").then((m) => m.ContractsScreen), { ssr: false });

export default function ContractsPage() {
  return <ContractsScreen />;
}
