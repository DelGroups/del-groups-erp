"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const ImportSettingsScreen = dynamic(() => import("@/modules/imports/pages").then((m) => m.ImportSettingsScreen), { ssr: false });

export default function ImportSettingsPage() {
  return <ImportSettingsScreen />;
}
