"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const DocumentsScreen = dynamic(() => import("@/modules/documents/pages").then((m) => m.DocumentsScreen), { ssr: false });

export default function DocumentsPage() {
  return <DocumentsScreen />;
}
