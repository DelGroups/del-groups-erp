"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { loadBudgetAccessAction } from "../../actions/budget";

const BudgetContext = createContext(false);

/** Carries BUDGET (server env, B1) to the menu. */
export function BudgetProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <BudgetContext.Provider value={enabled}>{children}</BudgetContext.Provider>;
}

export function useBudgetFlag(): boolean {
  return useContext(BudgetContext);
}

// One question per page load: is this user the head of a unit?
let headPromise: Promise<boolean> | null = null;

/**
 * The "Büdcə" menu item: BUDGET on and the user is an admin, a finance manager, the CEO (can_approve_budget) or
 * the head of a unit (org chart, asked once from the server).
 */
export function useBudgetMenu(): boolean {
  const enabled = useBudgetFlag();
  const { can, isAdmin, user } = useAuth();
  const byRole = isAdmin || can("can_manage_finance") || can("can_approve_budget");
  const [isHead, setIsHead] = useState(false);
  useEffect(() => {
    if (!enabled || byRole || !user) return;
    let live = true;
    headPromise ??= loadBudgetAccessAction().then((r) => r.success && r.data.headUnits.length > 0, () => false);
    void headPromise.then((v) => {
      if (live) setIsHead(v);
    });
    return () => {
      live = false;
    };
  }, [enabled, byRole, user]);
  return enabled && (byRole || isHead);
}
