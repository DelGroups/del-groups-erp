import { Suspense } from "react";
import { notFound } from "next/navigation";
import { isBudgetEnabled } from "@/lib/features/budget";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

/** B1: one unit's budget request (the head edits, the CEO decides). A 404 while BUDGET is off. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  if (!isBudgetEnabled()) notFound();
  const { id } = await params;
  return (
    <Suspense>
      <PageClient requestId={id} />
    </Suspense>
  );
}
