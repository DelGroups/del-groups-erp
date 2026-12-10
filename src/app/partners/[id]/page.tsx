import { notFound } from "next/navigation";
import { isValidUuid } from "@/lib/auth/validate";
import { isPartyScreenEnabled } from "@/lib/features/partyScreen";
import PartyCardPageClient from "./page.client";

export const dynamic = "force-dynamic";

/** One counterparty (party plan row 9). 404 while PARTY_SCREEN is off or the id is not a uuid. */
export default async function PartyCardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isPartyScreenEnabled() || !isValidUuid(id)) notFound();
  return <PartyCardPageClient id={id} />;
}
