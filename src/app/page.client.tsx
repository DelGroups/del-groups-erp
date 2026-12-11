"use client";

import React from "react";
import dynamic from "next/dynamic";
import AppsPageClient from "@/app/apps/page.client";
import { useNewUi } from "@/components/shell/NewUiProvider";

const HomeDashboard = dynamic(() => import("@/components/home/HomeDashboard"), { ssr: false });

/** Home: the app launcher (every module as a tile, the user picks one), or the widget home for users who get NEW_HOME. */
export default function HomePage() {
  const { newHome } = useNewUi();
  return newHome ? <HomeDashboard /> : <AppsPageClient />;
}
