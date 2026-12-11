import { notFound } from "next/navigation";
import { isNewImportsEnabled } from "@/lib/features/newImports";
import ImportsNewUiOnly from "./page.client";

export const dynamic = "force-dynamic";

/** Import shipments (IMP-1): new UI only and behind NEW_IMPORTS; otherwise a 404. */
export default function ImportsPage() {
  if (!isNewImportsEnabled()) notFound();
  return <ImportsNewUiOnly />;
}
