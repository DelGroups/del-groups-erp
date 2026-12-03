"use client";

import { OwnerFundsPage } from "@/modules/accounting/pages";
import { LotAutoText, LotPicker, useLotTracking } from "@/modules/inventory";

// COA-5: the goods lines of a founder's product withdrawal pick lots with the inventory module's picker,
// passed in here because accounting does not depend on inventory.
const LOTS = { useEnabled: useLotTracking, Picker: LotPicker, Auto: LotAutoText };

export default function OwnerFundsClient({ founder1c }: { founder1c: boolean }) {
  return <OwnerFundsPage founder1c={founder1c} lots={founder1c ? LOTS : undefined} />;
}
