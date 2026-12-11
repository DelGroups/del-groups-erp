"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const CalendarScreen = dynamic(() => import("@/modules/calendar/pages").then((m) => m.CalendarScreen), { ssr: false });

export default function CalendarPage() {
  return <CalendarScreen />;
}
