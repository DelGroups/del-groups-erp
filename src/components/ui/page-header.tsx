"use client";

import React from "react";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { cn } from "@/lib/cn";

export type PageHeaderCrumb = { href?: string; label: string };

interface PageHeaderProps {
  title: string;
  /** Status chips next to the title. */
  badges?: React.ReactNode;
  subtitle?: string;
  icon?: React.ReactNode;
  breadcrumbs?: PageHeaderCrumb[];
  actions?: React.ReactNode;
  /** `chrome` — inside ListPageChrome (no extra border/padding). */
  variant?: "default" | "chrome";
  className?: string;
}

export default function PageHeader({
  title,
  badges,
  subtitle,
  icon,
  breadcrumbs,
  actions,
  variant = "default",
  className,
}: PageHeaderProps) {
  const isChrome = variant === "chrome";
  const heading = (
    <h2 className="flex items-center gap-2 text-lg font-bold text-app md:text-xl">
      {icon}
      {title}
    </h2>
  );

  return (
    <header
      className={cn(
        "flex flex-col justify-between gap-3 md:flex-row md:items-center",
        isChrome
          ? "bg-transparent px-0 py-0"
          : "app-glass border-b border-app px-3 py-3 md:px-4 lg:px-5",
        className
      )}
    >
      <div className="min-w-0">
        {breadcrumbs && breadcrumbs.length > 0 ? (
          <Breadcrumbs items={breadcrumbs} className="mb-2" />
        ) : null}
        {badges ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {heading}
            {badges}
          </div>
        ) : (
          heading
        )}
        {subtitle ? <p className="text-sm text-slate-700 dark:text-app-muted">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2 self-start">{actions}</div> : null}
    </header>
  );
}
