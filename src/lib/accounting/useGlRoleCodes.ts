"use client";

import { useEffect, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import { fetchGlRoleCodes, type GlRoleCodes } from "@/lib/accounting/roles";

let cached: Promise<GlRoleCodes> | null = null;

/**
 * The account code of each ledger role (COA-2), loaded once per page load. Screens use it to show
 * "Dt 2100 ..." previews; until it loads (or if it fails) the code is simply not shown.
 */
export function useGlRoleCodes(): GlRoleCodes {
  const [codes, setCodes] = useState<GlRoleCodes>({});
  useEffect(() => {
    let alive = true;
    cached ??= fetchGlRoleCodes(getSupabaseClient()).catch((e: unknown) => {
      cached = null;
      console.error("[accounting] gl role codes", e instanceof Error ? e.message : e);
      return {};
    });
    void cached.then((c) => {
      if (alive) setCodes(c);
    });
    return () => {
      alive = false;
    };
  }, []);
  return codes;
}
