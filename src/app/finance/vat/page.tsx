import { notFound } from "next/navigation";
import { isVatGlEnabled } from "@/lib/features/vatGl";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

/** VAT-2: VAT settlement (admins and can_manage_finance); a 404 while VAT_GL is off. In the Finance menu only while VAT_GL is on. */
export default function Page() {
  if (!isVatGlEnabled()) notFound();
  return <PageClient />;
}
