import { notFound } from "next/navigation";
import { isVatGlEnabled } from "@/lib/features/vatGl";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

/** VAT-2: VAT settlement (admins and can_manage_finance); a 404 while VAT_GL is off. Not in the menu. */
export default function Page() {
  if (!isVatGlEnabled()) notFound();
  return <PageClient />;
}
