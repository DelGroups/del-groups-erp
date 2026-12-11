"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const SalesReportScreen = dynamic(() => import("@/modules/sales/pages").then((m) => m.SalesReportScreen), { ssr: false });

export default function SalesReportPage() {
  return <SalesReportScreen />;
}
