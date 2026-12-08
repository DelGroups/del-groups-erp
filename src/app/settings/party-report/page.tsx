import PageClient from "./page.client";
import { isPartyMergeEnabled } from "@/lib/features/partyMerge";
import { isPartyBalancesEnabled } from "@/lib/features/partyBalances";

export const dynamic = "force-dynamic";

/** PARTY-1: duplicate and unlinked counterparties (admins). PARTY-5: merge tools behind PARTY_MERGE.
 * PARTY-8: stored-vs-ledger balances behind PARTY_BALANCES. */
export default function Page() {
  return <PageClient mergeEnabled={isPartyMergeEnabled()} balancesEnabled={isPartyBalancesEnabled()} />;
}
