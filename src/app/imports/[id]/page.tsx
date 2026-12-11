import { notFound } from "next/navigation";
import { isValidUuid } from "@/lib/auth/validate";
import { isNewImportsEnabled } from "@/lib/features/newImports";
import ImportShipmentPageClient from "./page.client";

export const dynamic = "force-dynamic";

/** One import shipment, or "new" for a new draft (IMP-1). 404 while NEW_IMPORTS is off. */
export default async function ImportShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isNewImportsEnabled() || (id !== "new" && !isValidUuid(id))) notFound();
  return <ImportShipmentPageClient id={id} />;
}
