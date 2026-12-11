"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Layers, Upload, X } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import PageLayout from "@/components/layout/PageLayout";
import { StandardGrid } from "@/components/lists/StandardGrid";
import { UnifiedScope } from "@/components/ui/UnifiedText";
import { Combobox, ErrorState, SegmentedControl } from "@/design-system/components";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { useI18n } from "@/i18n/I18nProvider";
import { formatGridDate, formatQuantity } from "@/lib/dates/localeDate";
import { fetchPieceInventory, pieceRows, pieceSizeRows, type PieceKind, type PieceRow } from "../lib/pieceInventory";

/** PIECES_GENERAL: every piece in stock. A row is a product in a warehouse and opens to its sizes. Read only. */
export default function PieceInventoryPage() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const product = useSearchParams().get("product");
  const [text, setText] = useState("");
  const [warehouse, setWarehouse] = useState("");
  const [kind, setKind] = useState<PieceKind>("all");
  const list = useQuery({ queryKey: ["polywood", "inventory"], queryFn: fetchPieceInventory });
  const rows = useMemo(() => (list.data ? pieceRows(list.data.products, list.data.pieces, list.data, { product, warehouse, kind, text }) : []), [list.data, product, warehouse, kind, text]);
  const productById = useMemo(() => new Map(list.data?.products.map((p) => [p.id, p])), [list.data]);
  const number = (value: number) => formatQuantity(value, locale);
  const measure = (row: PieceRow) => `${number(row.measure)} ${row.mode === "area" ? "m²" : "m"}`;
  const sum = (of: (row: PieceRow) => number) => rows.reduce((total, row) => total + of(row), 0);
  const totals = (["length", "area"] as const)
    .map((mode) => ({ mode, value: rows.reduce((total, row) => (row.mode === mode ? total + row.measure : total), 0) }))
    .filter((part) => part.value > 0)
    .map((part) => `${number(Math.round(part.value * 1000) / 1000)} ${part.mode === "area" ? "m²" : "m"}`)
    .join(" + ");
  const kindText = (row: PieceRow) => (row.full ? row.fullUnit : t("pieces.offcut"));

  return (
    <PageLayout>
      <UnifiedScope>
        <DocumentPageHeader
          icon={<Layers className="h-6 w-6 text-app-accent" />}
          title={t("pieces.pageTitle")}
          description={t("pieces.pageDescription")}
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
            <StandardGrid<PieceRow>
              id="piece-inventory"
              label={t("pieces.pageTitle")}
              rows={rows}
              rowKey={(r) => r.key}
              loading={list.isLoading}
              empty={t("pieces.empty")}
              showCount
              toolbarStart={
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <input className="ds-input w-full max-w-[14rem]" value={text} aria-label={t("common.search")} placeholder={t("common.search")} onChange={(e) => setText(e.target.value)} />
                  <Combobox
                    aria-label={t("common.warehouse")}
                    value={warehouse}
                    onChange={(v) => setWarehouse(v ?? "")}
                    options={[{ value: "", label: t("pieces.allWarehouses") }, ...[...(list.data?.warehouses ?? [])].map(([id, name]) => ({ value: id, label: name }))]}
                    labels={comboboxLabels(t)}
                    locale={locale}
                    width="md"
                  />
                  <SegmentedControl
                    label={t("pieces.kind")}
                    size="sm"
                    value={kind}
                    onValueChange={(value) => setKind(value as PieceKind)}
                    options={[
                      { id: "all", label: t("pieces.kindAll") },
                      { id: "full", label: t("pieces.kindFull") },
                      { id: "cut", label: t("pieces.kindCut") },
                    ]}
                  />
                  {product ? (
                    <Link href="/polywood" className="ds-btn ds-btn-sm">
                      <X className="h-3.5 w-3.5" aria-hidden />
                      {t("pieces.allProducts")}
                    </Link>
                  ) : null}
                </div>
              }
              subRows={(r) => (r.size !== null || !list.data ? null : pieceSizeRows(r, productById.get(r.productId)!, list.data, number))}
              subRowsLabel={t("polywood.viewPieces")}
              columns={[
                { key: "name", header: t("polywood.table.product"), width: 210, cell: (r) => (r.size === null ? r.name : `${number(r.pieces.length)} × ${r.size} (${kindText(r)})`), sortValue: (r) => r.name },
                { key: "code", header: t("polywood.table.code"), type: "code", width: 90, cell: (r) => (r.size === null ? r.code : ""), sortValue: (r) => r.code },
                { key: "warehouse", header: t("polywood.stats.warehouse"), width: 130, cell: (r) => (r.size === null ? r.warehouse : ""), sortValue: (r) => r.warehouse },
                { key: "measure", header: t("pieces.total"), type: "number", width: 150, cell: measure, sortValue: (r) => r.measure },
                { key: "asFull", header: t("pieces.asFull"), type: "number", width: 120, cell: (r) => `${number(r.asFull)} ${r.fullUnit}`, sortValue: (r) => r.asFull },
                { key: "full", header: t("pieces.kindFull"), type: "number", width: 90, cell: (r) => number(r.full), sortValue: (r) => r.full },
                { key: "cut", header: t("pieces.kindCut"), type: "number", width: 90, cell: (r) => number(r.cut), sortValue: (r) => r.cut },
                { key: "lots", header: t("pieces.lots"), width: 100, cell: (r) => r.lots || "—", sortValue: (r) => r.lots },
                { key: "oldest", header: t("pieces.oldest"), type: "date", width: 110, cell: (r) => (r.oldest ? formatGridDate(r.oldest) : "—"), sortValue: (r) => r.oldest },
              ]}
              totals={rows.length ? { measure: totals, full: number(sum((r) => r.full)), cut: number(sum((r) => r.cut)) } : null}
            />
          )}
        </main>
      </UnifiedScope>
    </PageLayout>
  );
}
