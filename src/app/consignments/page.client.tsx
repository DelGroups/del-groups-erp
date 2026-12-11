"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const ConsignmentsScreen = dynamic(() => import("@/modules/consignment/pages").then((m) => m.ConsignmentsScreen), { ssr: false });

export default function ConsignmentsPage() {
  return <ConsignmentsScreen />;
}
