"use client";

import React, { createContext, useContext } from "react";

/*
 * What the shell tells a page in the unified UI (UI-7, docs/ui-standard.md PAGE-1): the texts its
 * parts need. The breadcrumbs themselves are in the shell's top bar (NAV-2).
 */

export interface ChromeCrumb {
  label: string;
  /** Missing on the current page (the last crumb). */
  href?: string;
}

export interface PageChromeLabels {
  /** The "…" button of page actions. */
  more: string;
}

export interface PageChromeValue {
  labels: PageChromeLabels;
}

const PageChromeContext = createContext<PageChromeValue | null>(null);

export function PageChromeProvider({ value, children }: { value: PageChromeValue; children: React.ReactNode }) {
  return <PageChromeContext.Provider value={value}>{children}</PageChromeContext.Provider>;
}

export function usePageChrome(): PageChromeValue | null {
  return useContext(PageChromeContext);
}
