"use client";

import React, { useState } from "react";
import { createPortal } from "react-dom";
import { useDesignScope } from "@/design-system/components/DesignScope";

/**
 * Windows rendered from inside a list cell. A sticky cell is its own layer, so a window drawn in it
 * stays under the list's sticky header and fixed columns, whatever its z-index. In a list cell the
 * children move to the page's overlay layer; anywhere else (a page, a dialog that traps focus) they
 * stay where they are. Radix dialogs do this on their own; use it for the classic overlays.
 */
export function OverlayPortal({ children }: { children: React.ReactNode }) {
  const { portalContainer } = useDesignScope();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <span hidden ref={setAnchor} />
      {!anchor
        ? null
        : anchor.closest("td, th")
          ? // React events still bubble to the row: data-grid-stop keeps a click in the window from opening it.
            createPortal(<div data-grid-stop="" style={{ display: "contents" }}>{children}</div>, portalContainer ?? document.body)
          : children}
    </>
  );
}
