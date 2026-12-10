"use client";

import dynamic from "next/dynamic";

const PartyCardScreen = dynamic(() => import("@/components/partners/screen/PartyCardScreen"), { ssr: false });

export default function PartyCardPageClient({ id }: { id: string }) {
  return <PartyCardScreen id={id} />;
}
