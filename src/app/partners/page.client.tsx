"use client";

import dynamic from "next/dynamic";
import type { RoleFilter } from "@/lib/partners/partyScreen";

const PartyListScreen = dynamic(() => import("@/components/partners/screen/PartyListScreen"), { ssr: false });

export default function PartyListPageClient(props: { initialRole: RoleFilter; initialDebtors: boolean }) {
  return <PartyListScreen {...props} />;
}
