import PageClient from "./page.client";
import { isPartyMergeEnabled } from "@/lib/features/partyMerge";

export const dynamic = "force-dynamic";

/** PARTY-1: duplicate and unlinked counterparties (admins). PARTY-5: merge tools behind PARTY_MERGE. */
export default function Page() {
  return <PageClient mergeEnabled={isPartyMergeEnabled()} />;
}
