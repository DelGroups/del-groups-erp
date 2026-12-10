import { notFound } from "next/navigation";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

/** CUR-1: exchange rates (admins and can_manage_finance); a 404 while MULTI_CURRENCY is off. */
export default function Page() {
  if (!isMultiCurrencyEnabled()) notFound();
  return <PageClient />;
}
