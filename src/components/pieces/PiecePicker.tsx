"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Minus, Plus } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useI18n } from "@/i18n/I18nProvider";
import { formatQuantity } from "@/lib/dates/localeDate";
import { pieceLabel, totalMeasure } from "@/lib/pieces/cutProduct";
import type { StockPiece } from "@/lib/pieces/planCuts";
import { fetchProductPieces, groupBySize } from "@/lib/pieces/stockPieces";

/**
 * PIECES-GENERAL: the pieces a line takes out of a warehouse, chosen by size ("2 of 4 m, 1 of 1.5 m").
 * Renders nothing for a product that is not sold with cutting.
 */
export function PiecePicker({
  productId,
  warehouseId,
  documentId,
  value,
  taken,
  onChange,
  label,
  disabled,
}: {
  productId: string;
  warehouseId: string;
  documentId?: string | null;
  value: readonly string[];
  /** Pieces other lines of the document already have. */
  taken?: ReadonlySet<string>;
  onChange: (pieces: StockPiece[], unit: string) => void;
  label: string;
  disabled?: boolean;
}) {
  const { t, locale } = useI18n();
  const list = useQuery({
    queryKey: ["polywood", "product-pieces", productId, warehouseId, documentId ?? ""],
    queryFn: () => fetchProductPieces(productId, warehouseId, documentId),
    enabled: Boolean(productId && warehouseId),
    staleTime: 0,
  });
  const data = list.data;
  const mode = data?.mode;
  if (!data || !mode) return <span className="ds-subtle">—</span>;
  const format = (n: number) => formatQuantity(n, locale);
  const chosen = new Set(value);
  const free = data.pieces.filter((piece) => !taken?.has(piece.id) || chosen.has(piece.id));
  const picked = free.filter((piece) => chosen.has(piece.id));
  const pick = (next: StockPiece[]) => onChange(next, data.unit);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" className="ds-line-unit" style={{ maxWidth: "100%" }} aria-label={label}>
          <span>{picked.length ? t("pieces.picked", { count: picked.length, total: `${format(totalMeasure(picked))} ${mode === "area" ? "m²" : "m"}` }) : t("pieces.pick")}</span>
          <ChevronDown aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 min-w-[15rem] overflow-y-auto p-2" style={{ zIndex: "var(--ds-z-dropdown)" }}>
        {free.length === 0 ? <p className="ds-muted px-1 py-2 text-[length:var(--ds-text-sm)]">{t("pieces.none")}</p> : null}
        {groupBySize(free, (piece) => pieceLabel(piece, mode, format)).map((group) => {
          const own = group.pieces.filter((piece) => chosen.has(piece.id));
          const next = group.pieces.find((piece) => !chosen.has(piece.id));
          return (
            <div key={group.label} className="flex items-center gap-2 py-1 text-[length:var(--ds-text-sm)]">
              <span className="min-w-0 flex-1">{group.label}</span>
              <button type="button" className="ds-btn ds-btn-sm" aria-label={t("pieces.fewer", { size: group.label })} disabled={!own.length} onClick={() => pick(picked.filter((piece) => piece.id !== own[own.length - 1].id))}>
                <Minus className="h-3.5 w-3.5" aria-hidden />
              </button>
              <span className="min-w-[3.5rem] text-center tabular-nums">{`${own.length} / ${group.pieces.length}`}</span>
              <button type="button" className="ds-btn ds-btn-sm" aria-label={t("pieces.more", { size: group.label })} disabled={!next} onClick={() => next && pick([...picked, next])}>
                <Plus className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
