"use client";

import React from "react";
import { Plus } from "lucide-react";
import Button from "@/components/ui/button";
import PageHeader from "@/components/ui/page-header";

interface DocumentPageHeaderProps {
  icon: React.ReactNode;
  title: string;
  /** Status chips next to the title. */
  badges?: React.ReactNode;
  description: string;
  createLabel?: string;
  onCreate?: () => void;
  createDisabled?: boolean;
  extraActions?: React.ReactNode;
  backLink?: { href: string; label: string };
  /** Pass `chrome` when rendered inside ListPageChrome. */
  variant?: "default" | "chrome";
}

export default function DocumentPageHeader({
  icon,
  title,
  badges,
  description,
  createLabel,
  onCreate,
  createDisabled,
  extraActions,
  backLink,
  variant = "default",
}: DocumentPageHeaderProps) {
  const hasActions = Boolean(extraActions) || Boolean(createLabel && onCreate);

  return (
    <PageHeader
      variant={variant}
      icon={icon}
      title={title}
      badges={badges}
      subtitle={description}
      breadcrumbs={backLink ? [{ href: backLink.href, label: backLink.label }] : undefined}
      actions={
        hasActions ? (
          <>
            {extraActions}
            {createLabel && onCreate ? (
              <Button onClick={onCreate} disabled={createDisabled} className="shrink-0 whitespace-nowrap">
                <Plus className="h-4 w-4" />
                {createLabel}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}
