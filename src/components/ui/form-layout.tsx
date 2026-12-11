"use client";

import React from "react";
import { cn } from "@/lib/cn";

export interface FormLayoutBreadcrumb {
  label: string;
  href?: string;
}

export interface FormLayoutProps {
  title: string;
  subtitle?: React.ReactNode;
  /** Status chip next to the title. */
  status?: React.ReactNode;
  /** @deprecated Global breadcrumbs in PageLayout replace per-page trails. */
  breadcrumbs?: FormLayoutBreadcrumb[];
  actions?: React.ReactNode;
  /** When true, content spans the full viewport width (no max-w-7xl cap). */
  fullWidth?: boolean;
  /** Override default content area classes (default: space-y-4). */
  contentClassName?: string;
  children: React.ReactNode;
}

/**
 * Break out of ERPLayout padding so header and body share the same width. Beside the app's side menu
 * (--ds-bleed-start, components.css) it stops short of the menu instead of covering its edge.
 */
const formShellClass =
  "-ms-[var(--ds-bleed-start,var(--erp-content-padding-x))] -me-[var(--erp-content-padding-x)] w-[calc(100%+var(--ds-bleed-start,var(--erp-content-padding-x))+var(--erp-content-padding-x))]";
const formInsetClass = "ps-[var(--ds-bleed-start,var(--erp-content-padding-x))] pe-[var(--erp-content-padding-x)]";

export function FormLayout({
  title,
  subtitle,
  status,
  actions,
  fullWidth = false,
  contentClassName,
  children,
}: FormLayoutProps) {
  const widthClass = fullWidth ? "w-full" : "w-full max-w-7xl mx-auto";

  return (
    <div className={cn("min-h-full pb-8", formShellClass)}>
      <div className={cn("border-b border-app bg-app-card py-3 shadow-sm", formInsetClass)}>
        {/* With room for both, the buttons keep their place beside the title whatever else appears (a hint, a longer subtitle). */}
        <div className={`${widthClass} @container`}>
        <div className={`flex items-center justify-between gap-4 ${status ? "flex-wrap @3xl:flex-nowrap @3xl:items-start" : "max-sm:flex-wrap"}`}>
          <div className={status ? "min-w-0 @3xl:flex-1" : "min-w-0"}>
            <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-app md:text-xl">
              {title}
              {status ? <span className="ms-2 inline-flex align-middle text-sm font-medium">{status}</span> : null}
            </h1>
            {subtitle ? (
              <p className={cn("mt-0.5 text-sm text-slate-700 dark:text-app-muted", status && "@3xl:truncate")}>{subtitle}</p>
            ) : null}
          </div>
          {actions ? <div className={cn("flex items-center gap-3", status ? "min-w-0 max-w-full @3xl:max-w-[72%] @3xl:shrink-0" : "shrink-0")}>{actions}</div> : null}
        </div>
        </div>
      </div>

      <div
        className={cn(
          widthClass,
          formInsetClass,
          "py-6",
          contentClassName ?? "space-y-4"
        )}
      >
        {children}
      </div>
    </div>
  );
}
