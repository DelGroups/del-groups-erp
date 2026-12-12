import { isOrgChartEnabled } from "@/lib/features/orgChart";
import EmployeesPageClient from "./page.client";

export const dynamic = "force-dynamic";

export default function Page() {
  return <EmployeesPageClient orgChart={isOrgChartEnabled()} />;
}
