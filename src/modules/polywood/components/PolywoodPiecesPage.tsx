"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Layers, Upload } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import PageLayout from "@/components/layout/PageLayout";
import { StandardGrid } from "@/components/lists/StandardGrid";
import { UnifiedScope } from "@/components/ui/UnifiedText";
import { ErrorState } from "@/design-system/components";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import PieceInventoryPage from "./PieceInventoryPage";
import { useI18n } from "@/i18n/I18nProvider";
import { formatQuantity } from "@/lib/dates/localeDate";
import { fetchSheetPieceRows, sheetPieceLines, type SheetPieceRow } from "../lib/sheetPieces";

/**
 * The pieces of the sheet products (/polywood): per product and warehouse its metres, whole sheets and
 * off-cuts; a row opens to its piece lengths. Read only: pieces come from purchases, sales and the import.
 */
export default function PolywoodPiecesPage() {
  return usePiecesGeneral() ? <PieceInventoryPage /> : <SheetPieces />;
}

function SheetPieces() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const [search, setSearch] = useState("");
  const list = useQuery({ queryKey: ["polywood", "pieces"], queryFn: fetchSheetPieceRows });
  const rows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("az");
    return (list.data ?? []).filter((r) => !query || `${r.code} ${r.name}`.toLocaleLowerCase("az").includes(query));
  }, [list.data, search]);
  const metres = (value: number) => `${formatQuantity(value, locale)} m`;
  const sum = (of: (row: SheetPieceRow) => number) => rows.reduce((total, row) => total + of(row), 0);
  const isLine = (row: SheetPieceRow) => row.key.includes("#");

  return (
    <PageLayout>
      <UnifiedScope>
        <DocumentPageHeader
          icon={<Layers className="h-6 w-6 text-app-accent" />}
          title={t("polywood.pageTitle")}
          description={t("polywood.pageDescription")}
          extraActions={
            can("can_manage_products") ? (
              <Link href="/dashboard/inventory/polywood/import" className="btn-secondary inline-flex">
                <Upload className="h-4 w-4" />
                {t("polywood.tabs.import")}
              </Link>
            ) : null
          }
        />
        <main className="app-page-content flex-1 space-y-3">
          {list.isError ? (
            <ErrorState title={t("polywood.loadError")} retryLabel={t("common.refresh")} onRetry={() => void list.refetch()} />
          ) : (
            <StandardGrid<SheetPieceRow>
              id="polywood-pieces"
              label={t("polywood.pageTitle")}
              rows={rows}
              rowKey={(r) => r.key}
              loading={list.isLoading}
              empty={t("polywood.emptyInventory")}
              showCount
              toolbarStart={
                <input className="ds-input w-full max-w-xs" value={search} aria-label={t("common.search")} placeholder={t("common.search")} onChange={(e) => setSearch(e.target.value)} />
              }
              subRows={(r) => (isLine(r) ? null : sheetPieceLines(r))}
              subRowsLabel={t("polywood.viewPieces")}
              columns={[
                {
                  key: "name",
                  header: t("polywood.table.product"),
                  width: 240,
                  cell: (r) => (isLine(r) ? `${formatQuantity(r.pieces, locale)} × ${metres(r.lengths[0])} ${t(r.sheets ? "polywood.fullSheet" : "polywood.cutPiece")}` : r.name),
                  sortValue: (r) => r.name,
                },
                { key: "code", header: t("polywood.table.code"), type: "code", cell: (r) => (isLine(r) ? "" : r.code), sortValue: (r) => r.code },
                { key: "warehouse", header: t("polywood.stats.warehouse"), width: 160, cell: (r) => (isLine(r) ? "" : r.warehouse), sortValue: (r) => r.warehouse },
                { key: "metres", header: t("polywood.table.totalLength"), type: "number", width: 120, cell: (r) => metres(r.metres), sortValue: (r) => r.metres },
                { key: "sheets", header: t("polywood.table.fullSheets"), type: "number", width: 120, cell: (r) => (isLine(r) ? "" : formatQuantity(r.sheets, locale)), sortValue: (r) => r.sheets },
                { key: "cuts", header: t("polywood.table.cutBreakdown"), width: 220, cell: (r) => (isLine(r) ? "" : r.cutText || "—"), sortValue: (r) => r.pieces - r.sheets },
                { key: "pieces", header: t("polywood.table.pieces"), type: "number", width: 110, cell: (r) => formatQuantity(r.pieces, locale), sortValue: (r) => r.pieces },
              ]}
              totals={rows.length ? { metres: metres(sum((r) => r.metres)), sheets: formatQuantity(sum((r) => r.sheets), locale), pieces: formatQuantity(sum((r) => r.pieces), locale) } : null}
            />
          )}
        </main>
      </UnifiedScope>
    </PageLayout>
  );
}
