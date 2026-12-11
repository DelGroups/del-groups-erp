"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const CommissionsScreen = dynamic(() => import("@/modules/commissions/pages").then((m) => m.CommissionsScreen), { ssr: false });

export default function CommissionsPage() {
  return <CommissionsScreen />;
}
