"use client";

import dynamic from "next/dynamic";

const SCREENS = {
  leads: dynamic(() => import("@/modules/crm/pages").then((m) => m.CrmLeadsScreen), { ssr: false }),
  reports: dynamic(() => import("@/modules/crm/pages").then((m) => m.CrmReportsScreen), { ssr: false }),
  config: dynamic(() => import("@/modules/crm/pages").then((m) => m.CrmConfigScreen), { ssr: false }),
};

/** A page of the new CRM (NEW_CRM). */
export default function NewCrmPage({ screen }: { screen: keyof typeof SCREENS }) {
  const Screen = SCREENS[screen];
  return <Screen />;
}
