"use client";

import React from "react";
import NewShell from "@/components/shell/NewShell";

export interface ERPLayoutProps {
  children: React.ReactNode;
  pageTitle?: string;
  contentClassName?: string;
}

/** The app shell around a page: header, app menus and the one content scroller (NewShell). */
export function ERPLayout({ children, pageTitle, contentClassName }: ERPLayoutProps) {
  return (
    <NewShell pageTitle={pageTitle} contentClassName={contentClassName}>
      {children}
    </NewShell>
  );
}

export function ERPPage({
  pageTitle,
  subtitle,
  actions,
  children,
  className,
}: {
  pageTitle: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="mb-[var(--erp-space-5)] flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="erp-page-title !mb-0">{pageTitle}</h3>
          {subtitle ? <p className="mt-1 erp-body-muted">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </div>
  );
}

export default ERPLayout;
