"use client";

import dynamic from "next/dynamic";
import { PAYROLL_ENGINE_TABS } from "@/modules/payroll/pages";
import { useEnabledModules } from "@/hooks/useEnabledModules";

// Loaded in the browser only: the view engine is a large chunk.
const EmployeesScreen = dynamic(() => import("@/modules/hr/pages").then((m) => m.EmployeesScreen), { ssr: false });

/** HR employees, with the payroll tabs when the payroll module is enabled. */
export default function EmployeesPageClient({ orgChart = false }: { orgChart?: boolean }) {
  const { isEnabled } = useEnabledModules();
  return <EmployeesScreen extraTabs={isEnabled("payroll") ? PAYROLL_ENGINE_TABS : []} orgChart={orgChart} />;
}
