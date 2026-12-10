"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

/**
 * Can a purchase line be bought in another unit? Only where the database keeps the stock quantity
 * of such a line (20261231230000_purchase_line_unit.sql): without it the bought quantity would go into stock.
 */
export function usePurchaseLineUnits(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    void supabase
      .from("purchase_items")
      .select("stock_quantity")
      .limit(1)
      .then(({ error }) => {
        if (alive && !error) setOn(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  return on;
}
