"use client";

import dynamic from "next/dynamic";

const CrmDealFormScreen = dynamic(() => import("@/modules/crm/pages").then((m) => m.CrmDealFormScreen), { ssr: false });
const CrmPipelineDealScreen = dynamic(() => import("@/modules/crm/pages").then((m) => m.CrmPipelineDealScreen), { ssr: false });

/** One deal: the pipeline's deal page (NEW_CRM on) or the deal form. */
export default function DealPageClient({ id, newCrm }: { id: string; newCrm: boolean }) {
  return newCrm ? <CrmPipelineDealScreen id={id} /> : <CrmDealFormScreen id={id} />;
}
