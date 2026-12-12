"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only, like the employees screen.
const OrgChartPage = dynamic(() => import("@/modules/hr/pages").then((m) => m.OrgChartPage), { ssr: false });

export default function OrgChartPageClient() {
  return <OrgChartPage />;
}
