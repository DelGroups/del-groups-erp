"use client";

import React, { createContext, useContext, useMemo } from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { newShellActive } from "@/lib/shell/shell";
import { newHomeActive, type NewHomeAudience } from "@/lib/features/newHome";
import { uiUnifiedActive, type UiUnifiedAudience } from "@/lib/features/uiUnified";

export interface NewUiServerValue {
  /** Tenant brand colour for the new UI (system_settings.ui_brand), or null. */
  brand: string | null;
  /** NEW_CRM is on (server env): the new CRM pipeline replaces the deals screens in the new shell. */
  newCrm?: boolean;
  /** NEW_IMPORTS is on (server env): the Imports module (IMP-1) in the new shell. */
  newImports?: boolean;
  /** SETTINGS_V2 is on (server env): the new Settings layout (SET-1) in the new shell. */
  settingsV2?: boolean;
  /** NEW_HOME (server env) and NEW_HOME_AUDIENCE: the widget home page (prompt 24b). */
  newHome?: { enabled: boolean; audience: NewHomeAudience };
  /** UI_UNIFIED (server env) and UI_UNIFIED_AUDIENCE: the UI rulebook's shared parts (UI-7). */
  uiUnified?: { enabled: boolean; audience: UiUnifiedAudience };
}

interface NewUiValue {
  brand: string | null;
  /** Someone is signed in, or sign-in is still loading: the shell and its screens are shown. */
  active: boolean;
  /** NEW_CRM is on; only matters while `active`. */
  newCrm: boolean;
  /** NEW_IMPORTS is on; only matters while `active`. */
  newImports: boolean;
  /** SETTINGS_V2 is on; only matters while `active` (useSettingsItems combines both). */
  settingsV2: boolean;
  /** This user gets the widget home (NEW_HOME on, audience admins/all); only while `active`. */
  newHome: boolean;
  /** This user gets the unified UI (UI_UNIFIED on, audience admins/all); only while `active`. */
  uiUnified: boolean;
}

const OFF: NewUiValue = { brand: null, active: false, newCrm: false, newImports: false, settingsV2: false, newHome: false, uiUnified: false };
const NewUiContext = createContext<NewUiValue>(OFF);

/** What the shell and its screens need from the server: brand colour and flags. Must sit inside AuthProvider. */
export function NewUiProvider({ value, children }: { value: NewUiServerValue; children: React.ReactNode }) {
  const { ready, loading, isAdmin, user } = useAuth();

  const ctx = useMemo<NewUiValue>(() => {
    const authReady = ready && !loading;
    const active = newShellActive({ authReady, signedIn: !!user });
    return {
      brand: value.brand,
      active,
      newCrm: value.newCrm === true,
      newImports: value.newImports === true,
      settingsV2: value.settingsV2 === true,
      newHome: newHomeActive({ enabled: value.newHome?.enabled === true, audience: value.newHome?.audience ?? "admins", isAdmin }),
      uiUnified: uiUnifiedActive({ enabled: value.uiUnified?.enabled === true, audience: value.uiUnified?.audience ?? "admins", shellActive: active, isAdmin, authReady }),
    };
  }, [value.brand, value.newCrm, value.newImports, value.settingsV2, value.newHome?.enabled, value.newHome?.audience, value.uiUnified?.enabled, value.uiUnified?.audience, ready, loading, isAdmin, user]);

  return <NewUiContext.Provider value={ctx}>{children}</NewUiContext.Provider>;
}

export function useNewUi(): NewUiValue {
  return useContext(NewUiContext);
}

/** True while the unified UI (UI_UNIFIED, UI-7) is on for this user. */
export function useUiUnified(): boolean {
  return useContext(NewUiContext).uiUnified;
}
