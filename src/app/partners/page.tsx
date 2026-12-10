import { notFound } from "next/navigation";
import { isPartyScreenEnabled } from "@/lib/features/partyScreen";
import { parseRoleFilter } from "@/lib/partners/partyScreen";
import PartyListPageClient from "./page.client";

export const dynamic = "force-dynamic";

/** The one counterparty list (party plan row 9). 404 while PARTY_SCREEN is off. */
export default async function PartyListPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isPartyScreenEnabled()) notFound();
  const params = await searchParams;
  return <PartyListPageClient initialRole={parseRoleFilter(params.role)} initialDebtors={params.debtors === "1"} />;
}
