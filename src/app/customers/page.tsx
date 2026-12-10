import { redirectToPartyScreen, type PageSearchParams } from "@/lib/partners/partyScreenServer";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: PageSearchParams }) {
  // PARTY_SCREEN: the one counterparty list, with the customer role chosen.
  await redirectToPartyScreen("customer", searchParams);
  return <PageClient />;
}
