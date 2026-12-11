"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const ImportsScreen = dynamic(() => import("@/modules/imports/pages").then((m) => m.ImportsScreen), { ssr: false });

export default function ImportsPage() {
  return <ImportsScreen />;
}
