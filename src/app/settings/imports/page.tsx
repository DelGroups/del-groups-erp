import { notFound } from "next/navigation";
import { isNewImportsEnabled } from "@/lib/features/newImports";
import ImportSettingsPageClient from "./page.client";

export const dynamic = "force-dynamic";

/** Settings › Imports (IMP-1): 404 while NEW_IMPORTS is off. */
export default function ImportSettingsPage() {
  if (!isNewImportsEnabled()) notFound();
  return <ImportSettingsPageClient />;
}
