"use client";

import React from "react";
import { usePathname } from "next/navigation";
import ERPLayout from "@/components/layout/ERPLayout";
import AiAssistantWidget from "@/components/ai/AiAssistantWidget";
import AssistantPanel from "@/components/assistant/AssistantPanel";
import { useAssistantUi } from "@/components/assistant/AssistantProvider";
import { useEnabledModules } from "@/hooks/useEnabledModules";
import PermissionGuard from "@/components/auth/PermissionGuard";
import { getRequiredPermission } from "@/lib/auth/routePermissions";
import type { PermissionKey } from "@/types/database.types";

interface PageLayoutProps {
  children: React.ReactNode;
  /** Override auto-detected route permission. Pass `null` to skip guarding. */
  permission?: PermissionKey | null;
}

export default function PageLayout({ children, permission }: PageLayoutProps) {
  const pathname = usePathname();
  const aiEnabled = useEnabledModules().isEnabled("ai");
  // ASSISTANT_V2 (AST-2): the new assistant panel replaces the old widget; off by default.
  const assistantV2 = useAssistantUi().active;
  const requiredPermission =
    permission === undefined ? getRequiredPermission(pathname) : permission;

  const content = requiredPermission ? (
    <PermissionGuard permission={requiredPermission}>{children}</PermissionGuard>
  ) : (
    children
  );

  return (
    <>
      <ERPLayout contentClassName="min-h-0">{content}</ERPLayout>
      {aiEnabled ? assistantV2 ? <AssistantPanel floatingFromMd={false} /> : <AiAssistantWidget /> : null}
    </>
  );
}
