"use client";

import { BudgetRequestPage } from "@/modules/accounting/pages";

export default function BudgetRequestClient({ requestId }: { requestId: string }) {
  return <BudgetRequestPage requestId={requestId} />;
}
