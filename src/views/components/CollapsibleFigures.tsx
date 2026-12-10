"use client";

import React, { useId, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/design-system/components";
import type { Formatter } from "../logic";

/** Open unless the user collapsed it. */
function readOpen(storageKey: string): boolean {
  if (typeof window === "undefined") return true;
  try {
    return localStorage.getItem(storageKey) !== "0";
  } catch {
    return true;
  }
}

/**
 * UI_UNIFIED: a list's figures and charts in one collapsible "Göstəricilər" block, so the list can
 * start in the first screen (PAGE-3). Open by default; the choice is remembered under `storageKey`.
 */
export function CollapsibleFigures({ storageKey, t, children }: { storageKey: string; t: Formatter["t"]; children: React.ReactNode }) {
  const bodyId = useId();
  const [open, setOpen] = useState(() => readOpen(storageKey));
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(storageKey, open ? "0" : "1");
    } catch {
      // storage unavailable: the choice lasts until the page is left
    }
  };
  return (
    <section aria-label={t("tradeUi.figures")} className="ds-card ds-card-pad">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{t("tradeUi.figures")}</h2>
        <Button size="sm" icon={open ? ChevronUp : ChevronDown} aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
          {t(open ? "tradeUi.collapse" : "tradeUi.expand")}
        </Button>
      </div>
      <div id={bodyId} hidden={!open} className={open ? "mt-3 flex flex-col gap-3" : undefined}>
        {open ? children : null}
      </div>
    </section>
  );
}
