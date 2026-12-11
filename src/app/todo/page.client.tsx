"use client";

import dynamic from "next/dynamic";

// Loaded in the browser only: the view engine is a large chunk.
const TodoScreen = dynamic(() => import("@/modules/todo/pages").then((m) => m.TodoScreen), { ssr: false });

export default function TodoPage() {
  return <TodoScreen />;
}
