"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const ImportReportsScreen = dynamic(() => import("@/modules/imports/pages").then((m) => m.ImportReportsScreen), { ssr: false });

export default function ImportReportsPage() {
  return <ImportReportsScreen />;
}
