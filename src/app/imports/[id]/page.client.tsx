"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const ImportFormScreen = dynamic(() => import("@/modules/imports/pages").then((m) => m.ImportFormScreen), { ssr: false });

export default function ImportFormPage({ id }: { id: string }) {
  return <ImportFormScreen id={id} />;
}
