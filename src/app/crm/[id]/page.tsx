import { notFound } from "next/navigation";
import { isNewCrmEnabled } from "@/lib/features/newCrm";
import { isValidUuid } from "@/lib/auth/validate";
import DealPageClient from "./page.client";

export const dynamic = "force-dynamic";

/** One CRM deal in the view engine's form (prompt 17; new CRM with NEW_CRM, prompt 21). */
export default async function CrmDealPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidUuid(id)) notFound();
  return <DealPageClient id={id} newCrm={isNewCrmEnabled()} />;
}
