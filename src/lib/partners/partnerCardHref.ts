/** Where one counterparty opens: its card (PARTY_SCREEN on), else the old business partner page. */
export function partnerCardHref(partnerId: string, partyScreen: boolean): string {
  return `${partyScreen ? "/partners" : "/dashboard/partners"}/${encodeURIComponent(partnerId)}`;
}
