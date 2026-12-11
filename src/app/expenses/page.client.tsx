"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const ExpensesScreen = dynamic(() => import("@/modules/expenses/pages").then((m) => m.ExpensesScreen), { ssr: false });

export default function ExpensesPage() {
  return <ExpensesScreen />;
}
