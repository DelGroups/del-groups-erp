"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Eraser,
  Flag,
  Loader2,
  PencilLine,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Undo2,
  Upload,
  Download,
} from "lucide-react";
import { RowActionsMenu, type RowMenuItem } from "@/design-system/components";
import { LookupScope } from "@/components/lookups/LookupScope";
import { useRecordCrumb } from "@/components/shell/useShell";
import { formatGridDate } from "@/lib/dates/localeDate";
import { UnifiedScope } from "@/components/ui/UnifiedText";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useUnifiedText } from "@/components/ui/UnifiedText";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import PageLayout from "@/components/layout/PageLayout";
import PageHeader from "@/components/ui/page-header";
import { DateChangeButton, useDocumentDateChange } from "@/components/documents/DocumentDateChange";
import Button from "@/components/ui/button";
import Input from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import ConfirmDeleteModal from "@/components/ui/ConfirmDeleteModal";
import ToastMessage from "@/components/ui/ToastMessage";
import BarcodeScanField from "@/components/documents/BarcodeScanField";
import { ResizableTh } from "@/components/ui/table";
import { InventoryCountStatusBadge, VarianceAmount } from "./InventoryCountStatusBadge";
import { BackdatedBadge } from "./InventoryCountsPage";
import { useAuth } from "@/components/auth/AuthProvider";
import { useTableResize, type TableColumnSpecs } from "@/hooks/useTableResize";
import { useToast } from "@/hooks/useToast";
import { useI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/cn";
import { cellList, downloadTextFile, readSpreadsheet, rowsToCsv } from "@/lib/csv/csvUtils";
import {
  countImport,
  countImportTemplate,
  countPieceMode,
  countPieces,
  countPiecesInput,
  countPiecesText,
  parseCountPieces,
  pieceSizeDifferences,
} from "../lib/countPieces";
import { quantityInBase as countQtyInBase, quantityInUnit as countQtyInUnit, type ProductUnit } from "@/lib/products/productUnits";
import { useProductUnits } from "@/lib/products/productUnitsData";
import { LineUnitPicker } from "@/components/line-grid";
import {
  addInventoryCountProductAction,
  deleteInventoryCountAction,
  fetchInventoryCountAction,
  markUncountedAsZeroAction,
  postInventoryCountAction,
  reopenInventoryCountAction,
  resyncInventoryCountBookAction,
  scanInventoryCountAction,
  startInventoryCountAction,
  saveInventoryCountProgressAction,
  searchInventoryCountProductsAction,
  setInventoryCountResponsiblesAction,
  submitInventoryCountAction,
  unpostInventoryCountAction,
  updateInventoryCountHeaderAction,
  type InventoryCountLineInput,
} from "../actions/inventoryCount";
import {
  INVENTORY_COUNT_STATUSES,
  type InventoryCountDetail,
  type InventoryCountLine,
} from "../lib/inventoryCountTypes";
import {
  countCatalogState,
  markCatalogHits,
  matchesCountQuery,
  type InventoryCountProductHit,
} from "../lib/inventoryCountSearch";
import { countToday } from "../lib/inventoryCountDates";
import { canEditCountTeam, countTeamView, teamChanged } from "../lib/countTeam";
import { useCountTeam } from "./CountTeamFlag";
import { CountTeamPicker, useCountEmployeeOptions } from "./CountTeamPicker";
import { formatTime } from "@/lib/dates/localeDate";

const PAGE_SIZE = 100;
/** Start of the scan action's error when no product matches the code (see inventory_count_scan). */
const PRODUCT_NOT_FOUND = "Məhsul tapılmadı";
const EPS = 0.0005;
/** Quiet period after the last keystroke before unsaved counts are sent. */
const AUTOSAVE_MS = 1200;

/** Product name is the fluid column; the numeric columns are content-fit. */
const COUNT_GRID_COLUMNS: TableColumnSpecs = {
  no: { width: 52, minWidth: 40 },
  product: { width: 300, minWidth: 180, grow: 1 },
  expected: { width: 140, minWidth: 100 },
  actual: { width: 220, minWidth: 140 },
  difference: { width: 120, minWidth: 90 },
  value: { width: 160, minWidth: 110 },
};

const COUNT_IMPORT_INPUT = "inventory-count-import-file";

type LineFilter = "all" | "withBook" | "uncounted" | "variance" | "drift";

function fmtQty(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined) return "—";
  return Number(value.toFixed(digits)).toString();
}

function parseLengths(raw: string): number[] {
  return raw
    .split(/[,;\s]+/)
    .map((part) => Number(part.replace(",", ".")))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function pieceSummary(line: InventoryCountLine, which: "expected" | "actual"): string {
  const full = which === "expected" ? line.expected_full_sheets : line.actual_full_sheets;
  const cuts = which === "expected" ? line.expected_cut_pieces : line.actual_cut_pieces;
  const sides = which === "expected" ? line.expected_cut_sides : line.actual_cut_sides;
  const parts: string[] = [];
  if (full) parts.push(`${full} × ${fmtQty(line.full_sheet_length_m)} ${line.unit === "m²" ? "m²" : "m"}`);
  // PIECES-COUNT: an area piece with its sides.
  if (cuts && cuts.length) parts.push(countPieces(cuts, sides).map((p) => (p.side_l && p.side_w ? `${fmtQty(p.side_l)}×${fmtQty(p.side_w)}` : fmtQty(p.length_m))).join(", "));
  return parts.join(" + ") || "0";
}

function hasVariance(line: InventoryCountLine): boolean {
  return line.difference !== null && Math.abs(line.difference) > EPS;
}

// ─── Editable cells ─────────────────────────────────────────────────────────

/** "" → uncounted (null); a non-negative number → that; anything else → invalid (undefined). */
function parseQty(text: string): number | null | undefined {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function qtyText(value: number | null): string {
  return value === null ? "" : String(value);
}

function focusNextRow(index: number, current: HTMLInputElement) {
  const next = document.querySelector<HTMLInputElement>(`[data-count-input="${index + 1}"]`);
  if (next) next.focus();
  else current.blur();
}

/**
 * Counted quantity input. Every valid keystroke is reported as a draft and
 * auto-saved by the page; Enter jumps to the next row, like a count sheet.
 */
function QtyInput({
  line,
  index,
  units,
  onDraft,
}: {
  line: InventoryCountLine;
  index: number;
  /** UNITS-CUT: the product's other units (1 Qutu = 12 Ədəd); the count is typed in any of them and kept in its own. */
  units?: readonly ProductUnit[];
  onDraft: (line: InventoryCountLine, input: InventoryCountLineInput) => void;
}) {
  const { t } = useI18n();
  const [unit, setUnit] = useState("");
  const extra = unit ? units?.find((u) => u.unit === unit) : undefined;
  const factor = extra?.factor ?? 1;
  const inUnit = (value: number | null) => (value === null || factor === 1 ? value : countQtyInUnit(value, factor));
  const [draft, setDraft] = useState(qtyText(line.actual_qty));
  const [shown, setShown] = useState(line.actual_qty);
  // A scan or server refresh changed the value: show it unless the text already means it ("12." vs 12).
  if (line.actual_qty !== shown) {
    setShown(line.actual_qty);
    const typed = parseQty(draft);
    if ((typed === null || typed === undefined ? typed : countQtyInBase(typed, factor)) !== line.actual_qty) setDraft(qtyText(inUnit(line.actual_qty)));
  }
  const invalid = parseQty(draft) === undefined;
  const input = (
    <input
      data-count-input={index}
      inputMode="decimal"
      value={draft}
      placeholder="—"
      aria-invalid={invalid}
      onChange={(e) => {
        setDraft(e.target.value);
        const typed = parseQty(e.target.value);
        const next = typed === null || typed === undefined ? typed : countQtyInBase(typed, factor);
        if (next !== undefined && next !== line.actual_qty) onDraft(line, { kind: "qty", actual_qty: next });
      }}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          focusNextRow(index, e.currentTarget);
        }
      }}
      className={cn(
        "app-input h-8 w-full py-0 text-right font-mono text-sm tabular-nums",
        invalid && "border-rose-500 focus:border-rose-500 focus:ring-rose-500/30"
      )}
    />
  );
  if (!units?.length) return input;
  return (
    <>
      <div className="flex items-center gap-1">
        {input}
        <LineUnitPicker
          unit={unit || line.unit || "—"}
          options={[line.unit || "—", ...units.map((u) => u.unit)]}
          label={t("products.units.unit")}
          onChange={(picked) => {
            // The number typed stays: it is now that many of the other unit.
            const next = picked === (line.unit || "—") ? "" : picked;
            setUnit(next);
            const nextFactor = units.find((u) => u.unit === next)?.factor ?? 1;
            const typed = parseQty(draft);
            if (typed !== null && typed !== undefined) onDraft(line, { kind: "qty", actual_qty: countQtyInBase(typed, nextFactor) });
          }}
        />
      </div>
      {extra && line.actual_qty !== null ? (
        <p className="mt-0.5 text-xs text-app-muted">
          = {fmtQty(line.actual_qty)} {line.unit}
        </p>
      ) : null}
    </>
  );
}

/**
 * Polywood lines are counted as full sheets plus a list of pieces. PIECES-COUNT: "4, 4, 2.5" or "3x100" for a
 * length product, "2.44x1.22, 5*2x1" (with their sides) for one counted in m².
 */
function PieceInput({
  line,
  index,
  onDraft,
}: {
  line: InventoryCountLine;
  index: number;
  onDraft: (line: InventoryCountLine, input: InventoryCountLineInput) => void;
}) {
  const { t } = useI18n();
  const mode = countPieceMode(line);
  const savedText = countPiecesText(countPieces(line.actual_cut_pieces, line.actual_cut_sides));
  const signature = `${line.actual_full_sheets}|${savedText}`;
  const [full, setFull] = useState(line.actual_full_sheets === null ? "" : String(line.actual_full_sheets));
  const [cuts, setCuts] = useState(savedText);
  const [shown, setShown] = useState(signature);
  if (signature !== shown) {
    setShown(signature);
    setFull(line.actual_full_sheets === null ? "" : String(line.actual_full_sheets));
    // A scan or a refresh: what is typed stays when it already means the same pieces.
    if (countPiecesText(parseCountPieces(cuts, mode).pieces) !== savedText) setCuts(savedText);
  }

  const fullNum = full.trim() === "" ? null : Number(full.trim());
  const fullInvalid = fullNum !== null && (!Number.isInteger(fullNum) || fullNum < 0);
  const cutsBad = parseCountPieces(cuts, mode).bad;

  const report = (nextFull: string, nextCuts: string) => {
    const f = nextFull.trim() === "" ? null : Number(nextFull.trim());
    if (f !== null && (!Number.isInteger(f) || f < 0)) return;
    const read = parseCountPieces(nextCuts, mode);
    if (read.bad.length) return;
    if (`${f}|${countPiecesText(read.pieces)}` === signature) return;
    if (f === null && read.pieces.length === 0) onDraft(line, { kind: "pieces", full_sheets: null, cut_pieces: [] });
    else onDraft(line, countPiecesInput(f, read.pieces, mode));
  };

  return (
    // Q7: .app-input is width 100%, which squeezed the pieces box to a few pixels: both boxes get their own width,
    // and the row keeps room for them (the table scrolls on a phone instead).
    <div className="flex min-w-[14rem] items-center gap-1">
      <input
        data-count-input={index}
        inputMode="numeric"
        value={full}
        placeholder={t("inventoryCount.fullSheets")}
        title={t("inventoryCount.fullSheets")}
        aria-invalid={fullInvalid}
        onChange={(e) => {
          setFull(e.target.value);
          report(e.target.value, cuts);
        }}
        onFocus={(e) => e.target.select()}
        style={{ width: "5.5rem", flex: "none" }}
        className={cn(
          "app-input h-8 py-0 text-right font-mono text-sm",
          fullInvalid && "border-rose-500 focus:border-rose-500 focus:ring-rose-500/30"
        )}
      />
      <input
        value={cuts}
        placeholder={mode === "area" ? t("inventoryCount.cutPiecesArea") : t("inventoryCount.cutPieces")}
        title={cutsBad.length ? t("inventoryCount.piecesBad", { text: cutsBad.join(", ") }) : mode === "area" ? t("inventoryCount.cutPiecesArea") : t("inventoryCount.cutPieces")}
        aria-invalid={cutsBad.length > 0}
        onChange={(e) => {
          setCuts(e.target.value);
          report(full, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            focusNextRow(index, e.currentTarget);
          }
        }}
        className="app-input h-8 py-0 font-mono text-xs"
        style={{ flex: "1 1 8rem", minWidth: "8rem", ...(cutsBad.length > 0 ? { borderColor: "var(--ds-danger)" } : {}) }}
      />
    </div>
  );
}

/** PIECES-COUNT: the sizes where the count and the book differ ("2.5 m: 3 → 2"). */
function SizeDifferences({ line }: { line: InventoryCountLine }) {
  const { t } = useI18n();
  const rows = pieceSizeDifferences(line);
  if (!rows.length) return null;
  return (
    <p className="mt-0.5 text-xs text-app-muted" title={t("inventoryCount.sizeDiffHint")}>
      {rows.map((r) => (
        <span key={r.size} className="mr-2 inline-block" style={{ color: r.counted > r.expected ? "var(--ds-success)" : "var(--ds-danger)" }}>
          {t("inventoryCount.sizeDiff", { size: r.size, book: r.expected, counted: r.counted })}
        </span>
      ))}
    </p>
  );
}

/** Mirrors the generated columns so the grid updates before the save returns. */
function applyDraft(line: InventoryCountLine, input: InventoryCountLineInput): InventoryCountLine {
  let next: InventoryCountLine;
  if (input.kind === "qty") {
    next = { ...line, actual_qty: input.actual_qty };
  } else {
    const cuts = input.cut_pieces || [];
    const cleared = input.full_sheets === null && cuts.length === 0;
    const sides = cleared ? null : input.cut_sides ?? null;
    const metres = (input.full_sheets || 0) * (line.full_sheet_length_m || 0) + cuts.reduce((a, b) => a + b, 0);
    next = {
      ...line,
      actual_full_sheets: cleared ? null : input.full_sheets ?? 0,
      actual_cut_pieces: cleared ? null : cuts,
      actual_cut_sides: sides,
      actual_qty: cleared ? null : Math.round(metres * 1000) / 1000,
    };
  }
  const difference = next.actual_qty === null ? null : next.actual_qty - next.expected_qty;
  return {
    ...next,
    difference,
    variance_value: difference === null ? null : Math.round(difference * next.unit_cost * 100) / 100,
  };
}

type SaveState =
  | { kind: "idle" }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "saved"; at: Date }
  | { kind: "error"; message: string };

function SaveIndicator({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  const { t } = useI18n();
  if (state.kind === "idle") return null;
  const base = "inline-flex items-center gap-1.5 text-xs font-semibold";
  if (state.kind === "dirty") {
    return (
      <span className={cn(base, "text-amber-600")}>
        <span className="h-2 w-2 rounded-full bg-amber-500" />
        {t("inventoryCount.saveDirty")}
      </span>
    );
  }
  if (state.kind === "saving") {
    return (
      <span className={cn(base, "text-app-muted")}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t("inventoryCount.saveSaving")}
      </span>
    );
  }
  if (state.kind === "saved") {
    return (
      <span className={cn(base, "text-emerald-600")}>
        <Check className="h-3.5 w-3.5" />
        {t("inventoryCount.saveSaved", {
          time: formatTime(state.at),
        })}
      </span>
    );
  }
  return (
    <span className={cn(base, "text-rose-600")} title={state.message}>
      <AlertTriangle className="h-3.5 w-3.5" />
      {t("inventoryCount.saveFailed")}
      <button type="button" onClick={onRetry} className="underline underline-offset-2 hover:text-rose-700">
        {t("inventoryCount.saveRetry")}
      </button>
    </span>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────

type PendingConfirm = "post" | "resync" | "zero" | null;

export default function InventoryCountDetailPage() {
  const { t } = useI18n();
  // UNITS-CUT: a line can be counted in another unit of its product (boxes of 12).
  const unitsMap = useProductUnits();
  const tt = useUnifiedText();
  // UI_UNIFIED: number and status in one title, one primary button, the rest in the "⋯" menu.
  const unified = useUiUnified();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const countId = params.id;
  const { can, isAdmin } = useAuth();
  const canPost = can("can_post_inventory_count");
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();

  const [doc, setDoc] = useState<InventoryCountDetail | null>(null);
  useRecordCrumb(unified ? doc?.document_number : null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [unpostOpen, setUnpostOpen] = useState(false);
  const [unpostReason, setUnpostReason] = useState("");
  const [headerForm, setHeaderForm] = useState<{ count_date: string; responsible_name: string; notes: string; team: string[] } | null>(null);
  // COUNT_TEAM (INV-4): responsible people from the employee list; the list loads with the dialog.
  const countTeam = useCountTeam();
  const employees = useCountEmployeeOptions(countTeam && headerForm !== null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LineFilter>("all");
  const [page, setPage] = useState(0);
  const [lastScan, setLastScan] = useState<{ lineId: string; text: string } | null>(null);
  const flashTimer = useRef<number | null>(null);

  // Unsaved counts, latest value per line. Flushed by auto-save, "Yadda saxla",
  // and before any step that needs the server to see every count.
  const pendingRef = useRef(new Map<string, InventoryCountLineInput>());
  const inflightRef = useRef<Promise<boolean> | null>(null);
  const [dirtyTick, setDirtyTick] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });

  const { containerRef, tableProps, columnProps } = useTableResize(COUNT_GRID_COLUMNS, {
    storageKey: "inventory-count-grid-columns-v1",
  });

  const load = useCallback(async () => {
    const result = await fetchInventoryCountAction(countId);
    if (result.success && result.data) setDoc(result.data);
    else if (!result.success) showError(result.error);
    setLoading(false);
  }, [countId, showError]);

  useEffect(() => {
    void load();
  }, [load]);
  // DOC_DATE_CHANGE (DATE-3): admins change a posted count's date in place (posted counts only;
  // a draft's date is edited in the header as before, F2).
  const dateChange = useDocumentDateChange(() => void load());

  const patchLine = useCallback((line: InventoryCountLine) => {
    setDoc((prev) => {
      if (!prev) return prev;
      const exists = prev.lines.some((l) => l.id === line.id);
      return {
        ...prev,
        lines: exists ? prev.lines.map((l) => (l.id === line.id ? line : l)) : [...prev.lines, line],
      };
    });
  }, []);

  /** Sends one batch of pending counts; lines edited again meanwhile keep their newer draft. */
  const flushOnce = useCallback(async (): Promise<boolean> => {
    const pending = pendingRef.current;
    if (pending.size === 0) return true;
    const batch = new Map(pending);
    pending.clear();
    setSaveState({ kind: "saving" });

    const result = await saveInventoryCountProgressAction(
      countId,
      Array.from(batch, ([line_id, input]) => ({ line_id, ...input }))
    );

    if (!result.success) {
      for (const [id, input] of batch) if (!pending.has(id)) pending.set(id, input);
      setSaveState({ kind: "error", message: result.error });
      showError(`${t("inventoryCount.saveFailed")}: ${result.error}`);
      return false;
    }

    const saved = new Map((result.data || []).map((line) => [line.id, line]));
    setDoc((prev) =>
      prev
        ? {
            ...prev,
            lines: prev.lines.map((line) =>
              saved.has(line.id) && !pending.has(line.id) ? (saved.get(line.id) as InventoryCountLine) : line
            ),
          }
        : prev
    );
    setSaveState(pending.size > 0 ? { kind: "dirty" } : { kind: "saved", at: new Date() });
    return true;
  }, [countId, showError, t]);

  /** Saves everything pending, waiting for any save already in flight. */
  const flushAll = useCallback(async (): Promise<boolean> => {
    while (inflightRef.current || pendingRef.current.size > 0) {
      if (inflightRef.current) {
        await inflightRef.current;
        continue;
      }
      const save = flushOnce();
      inflightRef.current = save;
      const ok = await save;
      inflightRef.current = null;
      if (!ok) return false;
    }
    return true;
  }, [flushOnce]);

  const handleDraft = useCallback(
    (line: InventoryCountLine, input: InventoryCountLineInput) => {
      pendingRef.current.set(line.id, input);
      patchLine(applyDraft(line, input));
      setSaveState({ kind: "dirty" });
      setDirtyTick((tick) => tick + 1);
    },
    [patchLine]
  );

  // Debounced auto-save: fires once typing pauses.
  useEffect(() => {
    if (dirtyTick === 0) return;
    const timer = window.setTimeout(() => void flushAll(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [dirtyTick, flushAll]);

  // Closing or reloading the tab with unsaved counts asks for confirmation.
  useEffect(() => {
    const pending = pendingRef.current;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (pending.size > 0 || inflightRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  // In-app navigation away (back link, sidebar) still delivers the last counts.
  useEffect(() => {
    const pending = pendingRef.current;
    return () => {
      if (pending.size === 0) return;
      void saveInventoryCountProgressAction(
        countId,
        Array.from(pending, ([line_id, input]) => ({ line_id, ...input }))
      );
    };
  }, [countId]);

  const lines = useMemo(() => doc?.lines ?? [], [doc]);

  // PIECES-COUNT: fill the count from a file (Excel / CSV): code or barcode, quantity, whole ones, pieces.
  const openImport = () => document.getElementById(COUNT_IMPORT_INPUT)?.click();
  const importHeaders = () => ({
    code: t("inventoryCount.import.code"),
    barcode: t("inventoryCount.import.barcode"),
    name: t("inventoryCount.import.name"),
    quantity: t("inventoryCount.import.quantity"),
    full: t("inventoryCount.import.full"),
    pieces: t("inventoryCount.import.pieces"),
  });
  const downloadImportTemplate = () => {
    const [header, ...rows] = countImportTemplate(lines, importHeaders());
    downloadTextFile(`${doc?.document_number || "inventory-count"}.csv`, rowsToCsv(header, rows));
  };
  const handleImportFile = async (file: File) => {
    try {
      const { rows } = await readSpreadsheet(file);
      const result = countImport(rows, lines, importHeaders());
      if (result.noColumns) {
        showError(t("inventoryCount.import.noColumns"));
        return;
      }
      for (const { line, input } of result.inputs) handleDraft(line, input);
      const problems = [
        ...(result.unknown.length ? [t("inventoryCount.import.unknown", { codes: cellList(result.unknown) })] : []),
        ...(result.bad.length ? [t("inventoryCount.import.bad", { rows: cellList(result.bad.map((b) => `${b.row}: ${b.text}`)) })] : []),
      ];
      if (problems.length) showError(`${t("inventoryCount.import.done", { count: result.inputs.length })} ${problems.join(" ")}`);
      else showSuccess(t("inventoryCount.import.done", { count: result.inputs.length }));
    } catch (err) {
      showError(err instanceof Error ? err.message : t("common.error"));
    }
  };
  const status = doc?.status ?? "draft";
  // Counting: scanner, catalog and quantities. Review: admins still edit quantities (fix F2).
  const counting = status === "in_progress";
  const editable = counting || (status === "review" && isAdmin);
  const isPosted = status === "posted";
  // Header: anyone in draft; admins while counting or in review; nobody once posted.
  const canEditHeader = status === "draft" || (isAdmin && (status === "in_progress" || status === "review"));
  // INV-4: the people may change where the header cannot (counting: anyone; posted: admins).
  const canEditTeam = countTeam && canEditCountTeam(status, isAdmin);
  const team = countTeamView(doc ?? { responsible_name: null });

  const summary = useMemo(() => {
    let counted = 0;
    let surplus = 0;
    let shortage = 0;
    let drift = 0;
    for (const line of lines) {
      if (line.actual_qty !== null) counted += 1;
      const value = isPosted ? line.applied_value : line.variance_value;
      if (value && value > 0) surplus += value;
      if (value && value < 0) shortage -= value;
      if (line.actual_qty !== null && Math.abs(line.drift_qty) > EPS) drift += 1;
    }
    return { counted, surplus, shortage, net: surplus - shortage, drift, uncounted: lines.length - counted };
  }, [lines, isPosted]);

  const filtered = useMemo(() => {
    return lines.filter((line) => {
      if (filter === "withBook" && Math.abs(line.expected_qty) <= EPS) return false;
      if (filter === "uncounted" && line.actual_qty !== null) return false;
      if (filter === "variance" && !hasVariance(line)) return false;
      if (filter === "drift" && Math.abs(line.drift_qty) <= EPS) return false;
      return matchesCountQuery(line, query);
    });
  }, [lines, query, filter]);

  // While counting, the search box also looks the text up in the product catalog;
  // the list above the table marks what is already counted and adds the rest.
  const [catalog, setCatalog] = useState<{ query: string; hits: InventoryCountProductHit[] }>({ query: "", hits: [] });
  const [addingId, setAddingId] = useState<string | null>(null);
  const catalogState = countCatalogState(counting, query, catalog.query);
  const catalogSearchable = catalogState === "loading" || catalogState === "ready";
  useEffect(() => {
    if (!catalogSearchable) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await searchInventoryCountProductsAction(query);
      if (!cancelled) setCatalog({ query, hits: result.success ? result.data || [] : [] });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [catalogSearchable, query]);
  const catalogHits = useMemo(
    () => (catalogState === "ready" ? markCatalogHits(catalog.hits, lines) : []),
    [catalogState, catalog, lines]
  );

  const handleAddProduct = async (product: InventoryCountProductHit) => {
    setAddingId(product.id);
    const result = await addInventoryCountProductAction(countId, product.id);
    setAddingId(null);
    if (!result.success || !result.data) {
      showError(result.success ? t("common.error") : result.error);
      return;
    }
    patchLine(result.data);
    setFilter("all");
    setPage(0);
    const text = t("inventoryCount.productAdded", { name: product.name });
    setLastScan({ lineId: result.data.id, text });
    showSuccess(text);
  };

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  // ─── Handlers ──────────────────────────────────────────────────────────────

  const run = async (fn: () => Promise<{ success: boolean; error?: string }>, onOk?: () => void) => {
    setBusy(true);
    const result = await fn();
    setBusy(false);
    if (!result.success) {
      showError(result.error || t("common.error"));
      return false;
    }
    onOk?.();
    await load();
    return true;
  };

  const handleStart = async () => {
    setBusy(true);
    const result = await startInventoryCountAction(countId);
    setBusy(false);
    if (!result.success) {
      showError(result.error);
      return;
    }
    showSuccess(t("inventoryCount.started", { lines: result.data?.lines ?? 0 }));
    await load();
  };

  const handleSaveProgress = async () => {
    if (await flushAll()) {
      setSaveState({ kind: "saved", at: new Date() });
      showSuccess(t("inventoryCount.progressSaved"));
    }
  };

  /** "Sayımı Bitir": saves every count, then closes counting (→ review). */
  const handleSubmit = async () => {
    setBusy(true);
    if (!(await flushAll())) {
      setBusy(false);
      return;
    }
    const result = await submitInventoryCountAction(countId);
    setBusy(false);
    if (!result.success) {
      showError(result.error);
      return;
    }
    const driftLines = result.data?.drift_lines ?? 0;
    showSuccess(
      driftLines > 0
        ? t("inventoryCount.submittedDrift", { count: driftLines })
        : t("inventoryCount.submitted")
    );
    if (driftLines > 0) {
      setFilter("drift");
      setPage(0);
    }
    await load();
  };

  const handleConfirm = async () => {
    const action = confirm;
    if (!action) return;
    if (action === "post") {
      setBusy(true);
      // An admin may have changed quantities in review: they must reach the server first.
      if (!(await flushAll())) {
        setBusy(false);
        return;
      }
      const result = await postInventoryCountAction(countId);
      setBusy(false);
      if (!result.success) {
        showError(result.error);
        return;
      }
      setConfirm(null);
      showSuccess(t("inventoryCount.posted", { docNo: result.data?.document_number || doc?.document_number || "" }));
      await load();
      return;
    }
    if (!(await flushAll())) return;
    const ok = await run(
      () => (action === "resync" ? resyncInventoryCountBookAction(countId) : markUncountedAsZeroAction(countId)),
      () => {
        if (action === "resync") showSuccess(t("inventoryCount.resynced"));
      }
    );
    if (ok) setConfirm(null);
  };

  const translateError = (error: string) => (error.startsWith("inventoryCount.") ? t(error) : error);

  const handleUnpost = async () => {
    if (!unpostReason.trim()) {
      showError(t("inventoryCount.unpostReasonRequired"));
      return;
    }
    setBusy(true);
    const result = await unpostInventoryCountAction(countId, unpostReason);
    setBusy(false);
    if (!result.success) {
      showError(translateError(result.error));
      return;
    }
    setUnpostOpen(false);
    setUnpostReason("");
    showSuccess(t("inventoryCount.unposted", { docNo: result.data?.document_number || doc?.document_number || "" }));
    await load();
  };

  const handleSaveHeader = async () => {
    if (!headerForm || !doc) return;
    setBusy(true);
    // COUNT_TEAM: the people first (the step the database may refuse: an employee who left, the
    // status rule), so a refusal changes nothing. Their names become the responsible text.
    let responsibleText = doc.responsible_name ?? "";
    let teamSaved = false;
    if (countTeam && teamChanged(countTeamView(doc).ids, headerForm.team)) {
      const result = await setInventoryCountResponsiblesAction(countId, headerForm.team);
      if (!result.success) {
        setBusy(false);
        showError(translateError(result.error));
        return;
      }
      responsibleText = result.data?.responsible_name ?? "";
      teamSaved = true;
    }
    if (canEditHeader) {
      const result = await updateInventoryCountHeaderAction(countId, {
        count_date: headerForm.count_date,
        notes: headerForm.notes,
        // With COUNT_TEAM the text follows the people (kept as the RPC wrote it).
        responsible_name: countTeam ? responsibleText : headerForm.responsible_name,
      });
      if (!result.success) {
        setBusy(false);
        showError(translateError(result.error));
        // The people are saved already: show them, so the page never shows an older state.
        if (teamSaved) await load();
        return;
      }
    }
    setHeaderForm(null);
    showSuccess(t("inventoryCount.headerSaved"));
    await load();
  };

  const handleDelete = async () => {
    setBusy(true);
    const result = await deleteInventoryCountAction(countId);
    setBusy(false);
    if (!result.success) {
      showError(result.error);
      return;
    }
    router.push("/inventory/counts");
  };

  const handleScan = async (code: string) => {
    // Typed counts go first so the scan increments the value the user sees.
    if (!(await flushAll())) return;
    const result = await scanInventoryCountAction(countId, code);
    if (!result.success || !result.data) {
      // Not a barcode or product code: put the text in the search box, so the
      // product can be found and added from the catalog list above the table.
      if (!result.success && result.error.startsWith(PRODUCT_NOT_FOUND)) {
        setQuery(code.trim());
        setPage(0);
        showError(t("inventoryCount.scanNotFound", { code: code.trim() }));
        return;
      }
      showError(result.success ? t("common.error") : result.error);
      return;
    }
    const { line, piece_length } = result.data;
    patchLine(line);
    setSaveState({ kind: "saved", at: new Date() });
    setLastScan({
      lineId: line.id,
      text:
        piece_length !== null
          ? t("inventoryCount.scannedPiece", { name: line.product_name, length: fmtQty(piece_length) })
          : t("inventoryCount.scanned", {
              name: line.product_name,
              qty: fmtQty(line.actual_qty),
              unit: line.unit || "",
            }),
    });
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setLastScan((s) => (s?.lineId === line.id ? { ...s, lineId: "" } : s)), 1500);
  };

  // ─── Render ────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <PageLayout>
        <p className="py-12 text-center text-sm text-app-muted">{t("common.loading")}</p>
      </PageLayout>
    );
  }

  if (!doc) {
    return (
      <PageLayout>
        <Link href="/inventory/counts" className="inline-flex items-center gap-1 text-sm text-app-accent">
          <ArrowLeft className="h-4 w-4" />
          {t("inventoryCount.back")}
        </Link>
      </PageLayout>
    );
  }

  // UI_UNIFIED: the actions that are not buttons; the same ones, with the same conditions, as below.
  const menuActions: RowMenuItem[] = [
    ...(dateChange.allowed && isPosted
      ? [{ key: "date", label: t("dateChange.action"), icon: <CalendarClock className="h-4 w-4" />, disabled: busy, onSelect: () => dateChange.open({ type: "inventory_count", id: doc.id, label: doc.document_number, date: doc.count_date ?? null }) }]
      : []),
    ...(status === "in_progress"
      ? [
          { key: "import", label: t("inventoryCount.import.action"), icon: <Upload className="h-4 w-4" />, disabled: busy, onSelect: openImport },
          { key: "template", label: t("inventoryCount.import.template"), icon: <Download className="h-4 w-4" />, disabled: busy, onSelect: downloadImportTemplate },
        ]
      : []),
    ...(status === "in_progress" ? [{ key: "zero", label: t("inventoryCount.markUncountedZero"), icon: <Eraser className="h-4 w-4" />, disabled: busy || summary.uncounted === 0, onSelect: () => setConfirm("zero") }] : []),
    ...(status === "review" ? [{ key: "reopen", label: t("inventoryCount.reopen"), icon: <Undo2 className="h-4 w-4" />, disabled: busy, onSelect: () => void run(() => reopenInventoryCountAction(countId), () => showSuccess(t("inventoryCount.reopened"))) }] : []),
    ...(isPosted && isAdmin ? [{ key: "unpost", label: t("inventoryCount.unpost"), icon: <Undo2 className="h-4 w-4" />, destructive: true, disabled: busy, onSelect: () => setUnpostOpen(true) }] : []),
    ...(status !== "posted" ? [{ key: "delete", label: t("common.delete"), icon: <Trash2 className="h-4 w-4" />, destructive: true, disabled: busy, onSelect: () => setDeleteOpen(true) }] : []),
  ];
  const badges = (
    <>
      <InventoryCountStatusBadge status={status} />
      {doc.book_as_of ? <BackdatedBadge date={doc.count_date} /> : null}
      {doc.post_revision > 0 ? (
        <Badge variant="neutral">{t("inventoryCount.revisionBadge", { revision: doc.post_revision + 1 })}</Badge>
      ) : null}
    </>
  );

  const stepIndex = INVENTORY_COUNT_STATUSES.indexOf(status);

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {!unified && dateChange.allowed && isPosted ? (
        <DateChangeButton
          disabled={busy}
          onClick={() => dateChange.open({ type: "inventory_count", id: doc.id, label: doc.document_number, date: doc.count_date ?? null })}
        />
      ) : null}
      {canEditHeader || canEditTeam ? (
        <Button
          appearance="outline"
          color="secondary"
          disabled={busy}
          onClick={() =>
            setHeaderForm({
              count_date: doc.count_date,
              responsible_name: doc.responsible_name || "",
              notes: doc.notes || "",
              team: team.ids,
            })
          }
        >
          <PencilLine className="h-4 w-4" />
          {canEditHeader ? t("inventoryCount.editHeader") : t("inventoryCount.team.edit")}
        </Button>
      ) : null}
      {!unified && isPosted && isAdmin ? (
        <Button appearance="outline" color="danger" onClick={() => setUnpostOpen(true)} disabled={busy}>
          <Undo2 className="h-4 w-4" />
          {t("inventoryCount.unpost")}
        </Button>
      ) : null}
      {!unified && status !== "posted" ? (
        <Button appearance="outline" color="danger" onClick={() => setDeleteOpen(true)} disabled={busy}>
          <Trash2 className="h-4 w-4" />
          {t("common.delete")}
        </Button>
      ) : null}
      {status === "draft" ? (
        <Button onClick={() => void handleStart()} loading={busy}>
          <Play className="h-4 w-4" />
          {t("inventoryCount.startCounting")}
        </Button>
      ) : null}
      {status === "in_progress" ? (
        <>
          {unified ? null : (
            <>
          <Button appearance="outline" color="secondary" onClick={openImport} disabled={busy} title={t("inventoryCount.import.hint")}>
            <Upload className="h-4 w-4" />
            {t("inventoryCount.import.action")}
          </Button>
          <Button appearance="outline" color="secondary" onClick={downloadImportTemplate} disabled={busy}>
            <Download className="h-4 w-4" />
            {t("inventoryCount.import.template")}
          </Button>
          <Button
            appearance="outline"
            color="secondary"
            onClick={() => setConfirm("zero")}
            disabled={busy || summary.uncounted === 0}
          >
            <Eraser className="h-4 w-4" />
            {t("inventoryCount.markUncountedZero")}
          </Button>
          <span className="mx-1 hidden h-6 w-px bg-[color:var(--erp-border-default)] sm:block" />
            </>
          )}
          <SaveIndicator state={saveState} onRetry={() => void flushAll()} />
          <Button
            appearance="outline"
            color="primary"
            onClick={() => void handleSaveProgress()}
            loading={saveState.kind === "saving"}
            disabled={busy}
          >
            <Save className="h-4 w-4" />
            {t("inventoryCount.saveProgress")}
          </Button>
          <Button onClick={() => void handleSubmit()} loading={busy} disabled={summary.counted === 0}>
            <Flag className="h-4 w-4" />
            {tt("inventoryCount.submitForReview")}
          </Button>
        </>
      ) : null}
      {status === "review" ? (
        <>
          {isAdmin ? <SaveIndicator state={saveState} onRetry={() => void flushAll()} /> : null}
          {unified ? null : (
          <Button
            appearance="outline"
            color="secondary"
            onClick={() => void run(() => reopenInventoryCountAction(countId), () => showSuccess(t("inventoryCount.reopened")))}
            disabled={busy}
          >
            <Undo2 className="h-4 w-4" />
            {t("inventoryCount.reopen")}
          </Button>
          )}
          {canPost ? (
            <Button color={unified ? "primary" : "success"} onClick={() => setConfirm("post")} disabled={busy}>
              <CheckCircle2 className="h-4 w-4" />
              {tt("inventoryCount.validateApply")}
            </Button>
          ) : null}
        </>
      ) : null}
      <input
        id={COUNT_IMPORT_INPUT}
        type="file"
        accept=".csv,.xlsx,.xls"
        className="hidden"
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void handleImportFile(file);
        }}
      />
      {unified && menuActions.length ? (
        <LookupScope>
          <RowActionsMenu label={t("tradeUi.moreActions")} items={menuActions} />
        </LookupScope>
      ) : null}
    </div>
  );

  return (
    <PageLayout>
      <UnifiedScope>
      <Link
        href="/inventory/counts"
        className="mb-2 inline-flex items-center gap-1 text-xs font-semibold text-app-muted hover:text-app"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        {t("inventoryCount.back")}
      </Link>
      {unified ? null : (
      <div className="mb-1 flex flex-wrap items-center gap-1.5">
        {badges}
      </div>
      )}

      <PageHeader
        title={`${t("inventoryCount.listTitle")} — ${doc.document_number}`}
        badges={unified ? badges : undefined}
        subtitle={[
          doc.warehouse_name,
          doc.category_name
            ? [doc.category_name, doc.subcategory_name].filter(Boolean).join(" › ")
            : t("inventoryCount.allCategories"),
          unified ? formatGridDate(doc.count_date) : doc.count_date,
          doc.responsible_name,
        ]
          .filter(Boolean)
          .join(" · ")}
        icon={<ClipboardCheck className="h-5 w-5" />}
        actions={headerActions}
      />

      {/* Lifecycle stepper */}
      <ol className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {INVENTORY_COUNT_STATUSES.map((step, i) => {
          const done = i < stepIndex || isPosted;
          const current = i === stepIndex && !isPosted;
          return (
            <li
              key={step}
              className={cn(
                "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold",
                current && "border-[color:var(--erp-color-primary)] bg-[color:var(--erp-color-primary)]/10 text-app",
                done && "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
                !current && !done && "border-app text-app-muted"
              )}
            >
              <span
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px]",
                  done ? "border-emerald-500 bg-emerald-500 text-white" : "border-current"
                )}
              >
                {done ? <Check className="h-3 w-3" /> : i + 1}
              </span>
              {t(`inventoryCount.status_${step}`)}
            </li>
          );
        })}
      </ol>

      {status === "draft" ? (
        <div className="rounded-xl border border-dashed border-app bg-app-card p-8 text-center">
          <p className="text-sm text-app">{t("inventoryCount.draftInfo")}</p>
          <p className="mt-1 text-xs text-app-muted">{t("inventoryCount.startHint")}</p>
          <Button className="mt-4" appearance={unified ? "outline" : "solid"} onClick={() => void handleStart()} loading={busy}>
            <Play className="h-4 w-4" />
            {t("inventoryCount.startCounting")}
          </Button>
        </div>
      ) : (
        <>
          {/* Summary */}
          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
            {[
              { label: t("inventoryCount.summaryLines"), value: String(lines.length) },
              { label: t("inventoryCount.summaryCounted"), value: `${summary.counted} / ${lines.length}` },
              { label: t("inventoryCount.summarySurplus"), node: <VarianceAmount value={summary.surplus} /> },
              { label: t("inventoryCount.summaryShortage"), node: <VarianceAmount value={-summary.shortage} /> },
              { label: t("inventoryCount.summaryNet"), node: <VarianceAmount value={summary.net} /> },
            ].map((card) => (
              <div key={card.label} className="rounded-xl border border-app bg-app-card px-3 py-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-app-muted">{card.label}</p>
                <p className="mt-0.5 text-lg font-bold text-app">{card.node ?? card.value}</p>
              </div>
            ))}
          </div>

          {status === "review" ? (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
              <span className="flex items-center gap-2 text-app">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                {isAdmin ? t("inventoryCount.adminReviewEdit") : t("inventoryCount.reviewInfo")}
              </span>
              {summary.drift > 0 ? (
                <Button size="sm" appearance="outline" color="warning" onClick={() => setConfirm("resync")} disabled={busy}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t("inventoryCount.resyncBook")} ({summary.drift})
                </Button>
              ) : null}
            </div>
          ) : null}

          {status === "review" && doc.unposted_at ? (
            <Alert variant="danger" className="mb-4">
              {t("inventoryCount.unpostedInfo", {
                date: doc.unposted_at.slice(0, 16).replace("T", " "),
                reason: doc.unpost_reason || "",
              })}
            </Alert>
          ) : null}

          {isPosted ? (
            <div className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-app">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              {t("inventoryCount.postedInfo", { date: (doc.posted_at || "").slice(0, 16).replace("T", " ") })}
            </div>
          ) : null}

          {/* Toolbar: scanner (left) · search + segmented filter (right), bottom-aligned */}
          <div className="mb-4 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
            {counting ? (
              <BarcodeScanField
                plain={unified}
                onScan={handleScan}
                autoFocus
                label={t("inventoryCount.scanLabel")}
                placeholder={t("inventoryCount.scanPlaceholder")}
                className="w-full md:max-w-[400px]"
                inputClassName="h-10 py-0"
                labelAddon={
                  lastScan ? (
                    <span className="flex min-w-0 items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      <Check className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{lastScan.text}</span>
                    </span>
                  ) : null
                }
              />
            ) : null}

            <div className="flex w-full flex-col items-stretch gap-4 sm:flex-row sm:items-center md:ml-auto md:w-auto">
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-app-muted" />
                <Input
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(0);
                  }}
                  placeholder={t("inventoryCount.searchPlaceholder")}
                  className="h-10 py-0 pl-9"
                />
              </div>

              <div
                role="radiogroup"
                aria-label={t("inventoryCount.filterAll")}
                className="flex h-10 shrink-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-slate-100 p-1 dark:bg-white/5"
              >
                {(
                  [
                    ["all", t("inventoryCount.filterAll"), lines.length],
                    ["withBook", t("inventoryCount.filterWithBook"), lines.filter((line) => Math.abs(line.expected_qty) > EPS).length],
                    ["uncounted", t("inventoryCount.filterUncounted"), summary.uncounted],
                    ["variance", t("inventoryCount.filterVariance"), lines.filter(hasVariance).length],
                    ...(summary.drift > 0 ? [["drift", t("inventoryCount.filterDrift"), summary.drift]] : []),
                  ] as [LineFilter, string, number][]
                ).map(([key, label, count]) => {
                  const active = filter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        setFilter(key);
                        setPage(0);
                      }}
                      className={cn(
                        "inline-flex h-full items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-xs font-semibold transition-all",
                        active
                          ? "bg-white text-slate-900 shadow-sm dark:bg-white/15 dark:text-white"
                          : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                      )}
                    >
                      {label}
                      <span
                        className={cn(
                          "rounded px-1.5 py-px text-[10px] font-bold tabular-nums",
                          active
                            ? "bg-[color:var(--erp-color-primary)]/10 text-[color:var(--erp-color-primary)]"
                            : "bg-slate-200/70 text-slate-500 dark:bg-white/10 dark:text-slate-400"
                        )}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Catalog matches for the search box: add a product that is not in the count */}
          {catalogState !== "hidden" ? (
            <section
              aria-label={t("inventoryCount.notInListTitle")}
              className="mb-3 rounded-[var(--erp-radius-md)] border border-dashed border-[color:var(--erp-border-default)] bg-[color:var(--erp-bg-panel)] p-3"
            >
              <p className="text-xs font-semibold text-app">{t("inventoryCount.notInListTitle")}</p>
              <p className="mb-2 text-[11px] text-app-muted">{t("inventoryCount.notInListHint")}</p>
              {catalogState === "short" ? (
                <p className="py-1.5 text-xs text-app-muted">{t("inventoryCount.catalogTypeMore")}</p>
              ) : catalogState === "loading" ? (
                <p className="flex items-center gap-2 py-1.5 text-xs text-app-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("inventoryCount.catalogSearching")}
                </p>
              ) : catalogHits.length === 0 ? (
                <p className="py-1.5 text-xs text-app-muted">{t("inventoryCount.catalogNoMatches", { query: query.trim() })}</p>
              ) : (
                <ul className="max-h-64 divide-y divide-app overflow-y-auto">
                  {catalogHits.map((product) => (
                    <li key={product.id} className="flex items-center justify-between gap-3 py-1.5">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-app" title={product.name}>
                          {product.name}
                        </p>
                        <p className="truncate text-[11px] text-app-muted">
                          {[product.code, product.is_metric ? null : product.unit, product.is_metric ? t("inventoryCount.metricHint") : null]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      {product.inCount ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                          <Check className="h-3.5 w-3.5" />
                          {t("inventoryCount.inCount")}
                        </span>
                      ) : (
                        <Button
                          size="sm"
                          appearance="outline"
                          color="secondary"
                          className="shrink-0"
                          disabled={addingId !== null}
                          onClick={() => void handleAddProduct(product)}
                        >
                          {addingId === product.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                          {t("inventoryCount.addToCount")}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {/* Counting grid */}
          <div
            ref={containerRef}
            className="w-full overflow-x-auto rounded-[var(--erp-radius-md)] border border-[color:var(--erp-border-default)] bg-[color:var(--erp-bg-panel)]"
          >
            <table {...tableProps} className="app-table text-left text-sm">
              <thead className="border-b-2 border-[color:var(--erp-border-default)] bg-[color:var(--erp-bg-table-header)]">
                <tr>
                  <ResizableTh {...columnProps("no")} className="px-3 py-2.5 text-xs font-semibold uppercase text-app">
                    #
                  </ResizableTh>
                  <ResizableTh {...columnProps("product")} className="px-3 py-2.5 text-xs font-semibold uppercase text-app">
                    {t("inventoryCount.colProduct")}
                  </ResizableTh>
                  <ResizableTh {...columnProps("expected")} className="px-3 py-2.5 text-right text-xs font-semibold uppercase text-app">
                    {tt("inventoryCount.colExpected")}
                  </ResizableTh>
                  <ResizableTh {...columnProps("actual")} className="px-3 py-2.5 text-right text-xs font-semibold uppercase text-app">
                    {tt("inventoryCount.colActual")}
                  </ResizableTh>
                  <ResizableTh {...columnProps("difference")} className="px-3 py-2.5 text-right text-xs font-semibold uppercase text-app">
                    {t("inventoryCount.colDifference")}
                  </ResizableTh>
                  <ResizableTh {...columnProps("value")} className="px-3 py-2.5 text-right text-xs font-semibold uppercase text-app">
                    {tt("inventoryCount.colVarianceValue")}
                  </ResizableTh>
                </tr>
              </thead>
              <tbody className="divide-y divide-app">
                {pageRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-app-muted">
                      {t("inventoryCount.noLines")}
                    </td>
                  </tr>
                ) : (
                  pageRows.map((line, i) => {
                    const index = page * PAGE_SIZE + i;
                    const drifted = line.actual_qty !== null && Math.abs(line.drift_qty) > EPS;
                    const diff = isPosted ? line.applied_qty : line.difference;
                    const value = isPosted ? line.applied_value : line.variance_value;
                    return (
                      <tr
                        key={line.id}
                        className={cn(
                          "transition-colors hover:bg-app-card-hover",
                          lastScan?.lineId === line.id && "bg-emerald-500/15"
                        )}
                      >
                        <td className="px-3 py-1.5 font-mono text-xs text-app-muted">{line.line_no}</td>
                        <td className="overflow-hidden px-3 py-1.5">
                          <p className="truncate font-medium text-app" title={line.product_name}>
                            {line.product_name}
                          </p>
                          <p className="truncate text-[11px] text-app-muted">
                            {[line.product_code, line.unit, line.is_metric ? t("inventoryCount.metricHint") : null]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                          <span>{fmtQty(line.expected_qty)}</span>
                          {line.is_metric ? (
                            <p className="truncate text-[11px] text-app-muted">
                              {pieceSummary(line, "expected")}
                            </p>
                          ) : null}
                          {drifted ? (
                            <p
                              className="flex items-center justify-end gap-1 text-[11px] font-semibold text-amber-600"
                              title={t("inventoryCount.driftHint", { qty: fmtQty(line.drift_qty) })}
                            >
                              <AlertTriangle className="h-3 w-3" />
                              {line.drift_qty > 0 ? "+" : ""}
                              {fmtQty(line.drift_qty)}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          {editable ? (
                            line.is_metric ? (
                              <PieceInput line={line} index={index} onDraft={handleDraft} />
                            ) : (
                              <QtyInput line={line} index={index} units={unitsMap?.get(line.product_id)} onDraft={handleDraft} />
                            )
                          ) : line.actual_qty === null ? (
                            <span className="text-xs italic text-app-muted">{t("inventoryCount.notCounted")}</span>
                          ) : (
                            <span className="font-mono tabular-nums">
                              {fmtQty(line.actual_qty)}
                              {line.is_metric ? (
                                <span className="block truncate text-[11px] text-app-muted">
                                  {pieceSummary(line, "actual")}
                                </span>
                              ) : null}
                            </span>
                          )}
                          {editable && line.is_metric && line.actual_qty !== null ? (
                            <p className="mt-0.5 text-[11px] text-app-muted">= {fmtQty(line.actual_qty)} {line.unit === "m²" ? "m²" : "m"}</p>
                          ) : null}
                          {line.is_metric ? <SizeDifferences line={line} /> : null}
                        </td>
                        <td
                          className={cn(
                            "px-3 py-1.5 text-right font-mono font-semibold tabular-nums",
                            diff !== null && diff > EPS && "text-emerald-600",
                            diff !== null && diff < -EPS && "text-rose-600",
                            (diff === null || Math.abs(diff) <= EPS) && "text-app-muted"
                          )}
                        >
                          {diff === null ? "—" : `${diff > EPS ? "+" : ""}${fmtQty(diff)}`}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <VarianceAmount value={value} />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {filtered.length > PAGE_SIZE ? (
            <div className="mt-2 flex items-center justify-end gap-2 text-xs">
              <span className="text-app-muted">
                {t("inventoryCount.showingRange", {
                  from: page * PAGE_SIZE + 1,
                  to: Math.min((page + 1) * PAGE_SIZE, filtered.length),
                  total: filtered.length,
                })}
              </span>
              <Button size="sm" appearance="outline" color="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>
                {t("inventoryCount.prev")}
              </Button>
              <Button
                size="sm"
                appearance="outline"
                color="secondary"
                disabled={page >= pageCount - 1}
                onClick={() => setPage(page + 1)}
              >
                {t("inventoryCount.next")}
              </Button>
            </div>
          ) : null}
        </>
      )}

      <Modal
        open={confirm !== null}
        onOpenChange={(next) => (next || busy ? undefined : setConfirm(null))}
        title={
          confirm === "post"
            ? t("inventoryCount.postConfirmTitle")
            : confirm === "resync"
              ? t("inventoryCount.resyncBook")
              : t("inventoryCount.markUncountedZero")
        }
        className="max-w-md"
        footer={
          <>
            <Button appearance="outline" color="secondary" onClick={() => setConfirm(null)} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button color={confirm === "post" ? "success" : "warning"} onClick={() => void handleConfirm()} loading={busy}>
              {confirm === "post" ? tt("inventoryCount.validateApply") : t("common.confirm")}
            </Button>
          </>
        }
      >
        <p className="text-sm text-app-muted">
          {confirm === "post"
            ? t("inventoryCount.postConfirmMessage", {
                count: summary.counted,
                surplus: summary.surplus.toFixed(2),
                shortage: summary.shortage.toFixed(2),
              })
            : confirm === "resync"
              ? t("inventoryCount.resyncConfirm")
              : t("inventoryCount.markUncountedZeroConfirm", { count: summary.uncounted })}
        </p>
      </Modal>

      <Modal
        open={unpostOpen}
        onOpenChange={(next) => (next || busy ? undefined : setUnpostOpen(false))}
        title={t("inventoryCount.unpostTitle")}
        className="max-w-md"
        footer={
          <>
            <Button appearance="outline" color="secondary" onClick={() => setUnpostOpen(false)} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button color="danger" onClick={() => void handleUnpost()} loading={busy} disabled={!unpostReason.trim()}>
              {t("inventoryCount.unpost")}
            </Button>
          </>
        }
      >
        <Alert variant="danger" className="mb-3">
          {t("inventoryCount.unpostWarning")}
        </Alert>
        <label className="erp-label" htmlFor="unpost-reason">
          {t("inventoryCount.unpostReason")}
        </label>
        <textarea
          id="unpost-reason"
          rows={3}
          value={unpostReason}
          onChange={(e) => setUnpostReason(e.target.value)}
          placeholder={t("inventoryCount.unpostReasonPlaceholder")}
          className="app-input w-full resize-none text-sm"
        />
      </Modal>

      <Modal
        open={headerForm !== null}
        onOpenChange={(next) => (next || busy ? undefined : setHeaderForm(null))}
        title={canEditHeader ? t("inventoryCount.editHeaderTitle") : t("inventoryCount.team.editTitle")}
        className="max-w-md"
        footer={
          <>
            <Button appearance="outline" color="secondary" onClick={() => setHeaderForm(null)} disabled={busy}>
              {t("common.cancel")}
            </Button>
            <Button onClick={() => void handleSaveHeader()} loading={busy}>
              {t("common.save")}
            </Button>
          </>
        }
      >
        {headerForm ? (
          <div className="grid gap-3">
            {canEditHeader ? (
            <div>
              <label className="erp-label" htmlFor="header-date">
                {t("inventoryCount.countDate")}
              </label>
              <UnifiedControl>
                <Input
                  id="header-date"
                  type="date"
                  value={headerForm.count_date}
                  max={countToday()}
                  readOnly={!isAdmin}
                  onChange={(e) => setHeaderForm({ ...headerForm, count_date: e.target.value || headerForm.count_date })}
                />
              </UnifiedControl>
              {headerForm.count_date < countToday() ? (
                <Alert variant="warning" className="mt-2">
                  {t("inventoryCount.backdatedConfirm", { date: headerForm.count_date })}
                </Alert>
              ) : !isAdmin ? (
                <p className="mt-1 text-xs text-app-muted">{t("inventoryCount.dateTodayOnly")}</p>
              ) : null}
            </div>
            ) : null}
            <div className="min-w-0">
              <label className="erp-label" htmlFor="header-responsible">
                {t("inventoryCount.responsible")}
              </label>
              {countTeam ? (
                <CountTeamPicker
                  id="header-responsible"
                  value={headerForm.team}
                  onChange={(ids) => setHeaderForm({ ...headerForm, team: ids })}
                  options={employees.options}
                  chosen={doc.responsibles}
                  legacyText={team.legacyText}
                  loading={employees.loading}
                  error={employees.error}
                  onEmployeeCreated={employees.add}
                  disabled={!canEditTeam}
                />
              ) : (
              <Input
                id="header-responsible"
                value={headerForm.responsible_name}
                onChange={(e) => setHeaderForm({ ...headerForm, responsible_name: e.target.value })}
              />
              )}
            </div>
            {canEditHeader ? (
            <div>
              <label className="erp-label" htmlFor="header-notes">
                {t("inventoryCount.notes")}
              </label>
              <textarea
                id="header-notes"
                rows={2}
                value={headerForm.notes}
                onChange={(e) => setHeaderForm({ ...headerForm, notes: e.target.value })}
                className="app-input w-full resize-none text-sm"
              />
            </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <ConfirmDeleteModal
        open={deleteOpen}
        message={t("inventoryCount.deleteConfirm", { docNo: doc.document_number })}
        loading={busy}
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteOpen(false)}
      />
      <ToastMessage message={toastMessage} variant={toastVariant} />
      {dateChange.dialog}
      </UnifiedScope>
    </PageLayout>
  );
}
