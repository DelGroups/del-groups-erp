"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const CrmDealsScreen = dynamic(() => import("@/modules/crm/pages").then((m) => m.CrmDealsScreen), { ssr: false });
const CrmPipelineScreen = dynamic(() => import("@/modules/crm/pages").then((m) => m.CrmPipelineScreen), { ssr: false });

/** The CRM pipeline (NEW_CRM on) or the deals on the view engine. */
export default function CrmPage({ newCrm }: { newCrm: boolean }) {
  return newCrm ? <CrmPipelineScreen /> : <CrmDealsScreen />;
}
