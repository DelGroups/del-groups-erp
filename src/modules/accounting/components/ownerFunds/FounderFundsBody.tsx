"use client";

import { useMemo, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Landmark, Plus, Scale } from "lucide-react";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import { EntityLookup } from "@/components/lookups";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { LineGrid, LineNumberCell, LineProductCell, LineText, type LineCellContext, type LineColumn } from "@/components/line-grid";
import { Button, Chip, Combobox, DateField, Dialog, Drawer, ErrorState, Field, Toolbar, useToast } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels, lineGridLabels } from "@/i18n/uiStandardLabels";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatGridDateTime, formatMoney } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";
import { useGlRoleCodes } from "@/lib/accounting/useGlRoleCodes";
import {
  EMPTY_FOUNDER_OPEN,
  FOUNDER_FILTER_GROUPS,
  FOUNDER_KIND_GROUPS,
  OFFSET_FROM,
  OFFSET_TO,
  capitalSplit,
  drawingSplit,
  founderCashDirection,
  founderFilterGroup,
  founderJournalPreview,
  founderOperationAmount,
  founderWarnings,
  offsetLimit,
  offsetOpen,
  parseOwnerMoney,
  settlementAmount,
  validateFounderForm,
  withdrawalTotals,
  type FounderFieldErrors,
  type FounderFilterGroup,
  type FounderJournalLine,
  type FounderKind,
  type FounderOpen,
  type OffsetFrom,
  type OffsetTo,
  type WithdrawalLine,
  type WithdrawalMode,
  type WithdrawalSettle,
} from "@/lib/finance/ownerFunds";
import { cancelOwnerOperationAction, createFounderOperationAction, fetchFounderFundsAction, type FounderBalance, type FounderOperation } from "../../actions/ownerFunds";

const KEY = ["owner-funds", "founder-1c"] as const;

/**
 * The lot column of the goods lines. Accounting does not depend on inventory, so the route file passes the
 * inventory module's lot picker in (tests/moduleImports.test.mjs); without it the lots go FEFO (automatic).
 */
export interface FounderLotsSlot {
  useEnabled: () => boolean;
  Picker: ComponentType<{
    productId: string | null | undefined;
    warehouseId: string | null | undefined;
    quantity: number;
    unit?: string | null;
    value: readonly { lotId: string; qty: number }[] | null | undefined;
    onChange: (value: { lotId: string; qty: number }[] | null) => void;
    invalid?: boolean;
    label: string;
  }>;
  Auto: ComponentType;
}

const noLots = () => false;

interface Filter {
  search: string;
  group: FounderFilterGroup | "all";
  ownerId: string | null;
  status: "all" | "posted" | "cancelled";
  from: string | null;
  to: string | null;
}
const EMPTY_FILTER: Filter = { search: "", group: "all", ownerId: null, status: "all", from: null, to: null };

/** What the dialog opens with (the founder card's "Offset" pre-fills an offset). */
interface DialogStart {
  kind: FounderKind | null;
  ownerId?: string | null;
  ownerName?: string;
  offsetFrom?: OffsetFrom | null;
  offsetTo?: OffsetTo | null;
  amount?: string;
}

const openOf = (b: FounderBalance | undefined): FounderOpen =>
  b
    ? {
        capitalRegistered: b.capitalRegistered,
        capitalUnpaid: b.capitalUnpaid,
        loanPayable: b.loanPayable,
        dividendsPayable: b.dividendsPayable,
        drawings: b.drawings,
        loanReceivable: b.loanReceivable,
        goodsReceivable: b.goodsReceivable,
      }
    : EMPTY_FOUNDER_OPEN;

/** The offset that closes the most: the largest founder debt against the largest company debt. */
function bestOffset(o: FounderOpen): { from: OffsetFrom; to: OffsetTo; amount: number } {
  const from = [...OFFSET_FROM].sort((a, b) => offsetOpen(o, b) - offsetOpen(o, a))[0];
  const to = [...OFFSET_TO].sort((a, b) => offsetOpen(o, b) - offsetOpen(o, a))[0];
  return { from, to, amount: offsetLimit(o, from, to) };
}

/**
 * COA-5 (FOUNDER_1C on): founder operations the 1C way on /finance/owner-funds: the founder card from the
 * ledger, the operations with their Dt / Kt codes, a new operation with its journal preview.
 */
export default function FounderFundsBody({ lots }: { lots?: FounderLotsSlot }) {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const states = stateLabels(t);
  const g = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.${key}`, p);
  const f = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.f1c.${key}`, p);
  const [creating, setCreating] = useState<DialogStart | null>(null);
  const [open, setOpen] = useState<FounderOperation | null>(null);
  const [filter, setFilter] = useState<Filter>(EMPTY_FILTER);
  const [founderId, setFounderId] = useState<string | null>(null);

  const q = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const r = await fetchFounderFundsAction();
      if (!r.success) throw new Error(r.error.startsWith("ownerFunds.") ? t(r.error) : r.error);
      return r.data;
    },
  });
  const balances = useMemo(() => q.data?.balances ?? [], [q.data]);
  const selected = balances.find((b) => b.ownerId === founderId) ?? balances[0];
  const ops = useMemo(() => {
    const s = filter.search.trim().toLowerCase();
    return (q.data?.operations ?? []).filter(
      (o) =>
        (filter.group === "all" || founderFilterGroup(o.kind) === filter.group) &&
        (!filter.ownerId || o.ownerId === filter.ownerId) &&
        (filter.status === "all" || o.status === filter.status) &&
        (!filter.from || o.docDate >= filter.from) &&
        (!filter.to || o.docDate <= filter.to) &&
        (!s || o.docNo.toLowerCase().includes(s) || o.ownerName.toLowerCase().includes(s) || (o.notes ?? "").toLowerCase().includes(s)),
    );
  }, [q.data, filter]);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["owner-funds"] });
  const comboLabels = comboboxLabels(t);
  const dateLabels = dateFieldLabels(t);
  const canManage = can("can_manage_finance");
  const money = (v: number) => formatMoney(v, locale);

  const opColumns: StandardColumn<FounderOperation>[] = [
    { key: "no", header: g("colNo"), type: "code", width: 150, cell: (o) => <span className="ds-mono">{o.docNo}</span>, sortValue: (o) => o.docNo },
    { key: "date", header: g("date"), type: "date", cell: (o) => formatGridDate(o.docDate), sortValue: (o) => o.docDate },
    { key: "kind", header: g("kind"), width: 220, cell: (o) => f(`kind_${o.kind}`), sortValue: (o) => o.kind },
    { key: "owner", header: f("founder"), width: 200, cell: (o) => o.ownerName, sortValue: (o) => o.ownerName },
    { key: "debit", header: f("colDebit"), type: "code", width: 120, cell: (o) => <span className="ds-mono">{o.debitCodes || "—"}</span>, sortValue: (o) => o.debitCodes },
    { key: "credit", header: f("colCredit"), type: "code", width: 120, cell: (o) => <span className="ds-mono">{o.creditCodes || "—"}</span>, sortValue: (o) => o.creditCodes },
    { key: "account", header: g("account"), width: 160, cell: (o) => (o.accountId ? o.accountName : "—"), sortValue: (o) => o.accountName },
    {
      key: "amount",
      header: g("amount"),
      type: "money",
      className: "font-semibold",
      cell: (o) => {
        const dir = founderCashDirection(o.kind);
        return `${dir === "in" ? "+" : dir === "out" ? "−" : ""}${money(o.amount)}`;
      },
      sortValue: (o) => o.amount,
    },
    {
      key: "status",
      header: g("colStatus"),
      type: "status",
      samples: [g("status_posted"), g("status_cancelled")],
      cell: (o) => <Chip tone={o.status === "posted" ? "success" : "neutral"}>{g(`status_${o.status}`)}</Chip>,
      sortValue: (o) => o.status,
    },
  ];

  return (
    <>
      <DocumentPageHeader
        icon={<Landmark className="h-6 w-6 text-app-accent" />}
        title={t("nav.items.ownerFunds")}
        description={g("pageDescription")}
        extraActions={
          canManage ? (
            <Button variant="primary" icon={Plus} onClick={() => setCreating({ kind: null })}>
              {g("new")}
            </Button>
          ) : null
        }
      />
      <main className="app-page-content flex-1 space-y-4">
        {q.isError ? (
          <ErrorState title={states.errorTitle} description={q.error instanceof Error ? q.error.message : undefined} retryLabel={states.retry} onRetry={() => void q.refetch()} />
        ) : (
          <>
            <FounderCard
              balances={balances}
              selected={selected}
              loading={q.isLoading}
              canManage={canManage}
              onSelect={(id) => {
                setFounderId(id);
                setFilter({ ...filter, ownerId: id });
              }}
              onOffset={(b) => {
                const best = bestOffset(openOf(b));
                setCreating({ kind: "offset", ownerId: b.ownerId, ownerName: b.ownerName, offsetFrom: best.from, offsetTo: best.to, amount: best.amount > 0 ? String(best.amount) : "" });
              }}
            />
            <section aria-label={g("operationsTitle")} className="space-y-2">
              <h2 className="text-[length:var(--ds-text-md)] font-semibold">{g("operationsTitle")}</h2>
              <Toolbar
                label={g("filters")}
                start={
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label={g("search")} className="min-w-[12rem]">
                      {({ id }) => <input id={id} className="ds-input w-full" value={filter.search} placeholder={g("searchPlaceholder")} onChange={(e) => setFilter({ ...filter, search: e.target.value })} />}
                    </Field>
                    <Field label={f("typeGroup")}>
                      {({ id }) => (
                        <Combobox
                          id={id}
                          value={filter.group}
                          labels={comboLabels}
                          options={[{ value: "all", label: g("all") }, ...FOUNDER_FILTER_GROUPS.map((k) => ({ value: k, label: f(`fgroup_${k}`) }))]}
                          onChange={(v) => setFilter({ ...filter, group: (v as Filter["group"]) ?? "all" })}
                        />
                      )}
                    </Field>
                    <Field label={f("founder")}>
                      {({ id }) => <EntityLookup id={id} entity="partner" value={filter.ownerId} allowCreate={false} clearable onChange={(v) => setFilter({ ...filter, ownerId: v })} />}
                    </Field>
                    <Field label={g("colStatus")}>
                      {({ id }) => (
                        <Combobox
                          id={id}
                          width="sm"
                          value={filter.status}
                          labels={comboLabels}
                          options={(["all", "posted", "cancelled"] as const).map((s) => ({ value: s, label: s === "all" ? g("all") : g(`status_${s}`) }))}
                          onChange={(v) => setFilter({ ...filter, status: (v as Filter["status"]) ?? "all" })}
                        />
                      )}
                    </Field>
                    <Field label={g("dateFrom")}>{({ id }) => <DateField id={id} value={filter.from ?? ""} locale={locale} labels={dateLabels} onChange={(v) => setFilter({ ...filter, from: v || null })} />}</Field>
                    <Field label={g("dateTo")}>{({ id }) => <DateField id={id} value={filter.to ?? ""} locale={locale} labels={dateLabels} onChange={(v) => setFilter({ ...filter, to: v || null })} />}</Field>
                  </div>
                }
              />
              <StandardGrid<FounderOperation>
                id="founder-operations"
                label={g("operationsTitle")}
                rows={ops}
                rowKey={(o) => o.id}
                loading={q.isLoading}
                empty={g("empty")}
                columns={opColumns}
                onOpen={setOpen}
              />
            </section>
          </>
        )}
      </main>

      {creating ? (
        <FounderOperationDialog
          start={creating}
          balances={balances}
          vatRate={q.data?.vatRate ?? 18}
          lots={lots}
          accountCodes={q.data?.accountCodes ?? {}}
          onClose={() => setCreating(null)}
          onDone={() => {
            setCreating(null);
            refresh();
          }}
        />
      ) : null}
      <FounderOperationDrawer op={open} canManage={canManage} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); refresh(); }} />
    </>
  );
}

/** The founder card (partner statement card pattern): capital, what each side owes, the net. */
function FounderCard({
  balances,
  selected,
  loading,
  canManage,
  onSelect,
  onOffset,
}: {
  balances: readonly FounderBalance[];
  selected: FounderBalance | undefined;
  loading: boolean;
  canManage: boolean;
  onSelect: (id: string | null) => void;
  onOffset: (b: FounderBalance) => void;
}) {
  const { t, locale } = useI18n();
  const f = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.f1c.${key}`, p);
  const money = (v: number) => formatMoney(v, locale, { currency: "AZN", decimals: 2 });
  const fact = (label: string, value: number, strong = false) => (
    <div className="min-w-0">
      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{label}</dt>
      <dd className={`ds-num tabular-nums ${strong ? "font-semibold" : "font-medium"}`}>{money(value)}</dd>
    </div>
  );
  const o = openOf(selected);
  const canOffset = !!selected && canManage && bestOffset(o).amount > 0;
  return (
    <section aria-label={f("cardTitle")} className="ds-card flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label={f("founder")} className="min-w-[16rem]">
          {({ id }) => (
            <Combobox
              id={id}
              value={selected?.ownerId ?? null}
              labels={{ ...comboboxLabels(t), placeholder: loading ? comboboxLabels(t).loading : balances.length ? f("pickFounder") : f("noFounders") }}
              options={balances.map((b) => ({ value: b.ownerId, label: b.ownerName }))}
              onChange={(v) => onSelect(v ?? null)}
            />
          )}
        </Field>
        {selected ? (
          <div className="flex items-center gap-3">
            <Chip tone={selected.net > 0 ? "warning" : selected.net < 0 ? "info" : "neutral"}>{`${f("net")}: ${money(selected.net)}`}</Chip>
            {canOffset ? (
              <Button variant="secondary" icon={Scale} onClick={() => onOffset(selected)}>
                {f("offsetAction")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {selected ? (
        <>
          <div className="grid grid-cols-1 gap-4 border-t border-[color:var(--ds-border)] pt-3 md:grid-cols-3">
            <div className="flex flex-col gap-2">
              <h3 className="text-[length:var(--ds-text-sm)] font-semibold">{f("capitalBlock")}</h3>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                {fact(f("capitalRegistered"), o.capitalRegistered)}
                {fact(f("capitalUnpaid"), o.capitalUnpaid)}
              </dl>
            </div>
            <div className="flex flex-col gap-2">
              <h3 className="text-[length:var(--ds-text-sm)] font-semibold">{f("companyOwesBlock")}</h3>
              <dl className="grid grid-cols-3 gap-x-4 gap-y-2">
                {fact(f("loanPayable"), o.loanPayable)}
                {fact(f("dividendsPayable"), o.dividendsPayable)}
                {fact(f("total"), selected.companyOwes, true)}
              </dl>
            </div>
            <div className="flex flex-col gap-2">
              <h3 className="text-[length:var(--ds-text-sm)] font-semibold">{f("founderOwesBlock")}</h3>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                {fact(f("drawings"), o.drawings)}
                {fact(f("loanReceivable"), o.loanReceivable)}
                {fact(f("goodsReceivable"), o.goodsReceivable)}
                {fact(f("total"), selected.founderOwes, true)}
              </dl>
            </div>
          </div>
          <dl className="border-t border-[color:var(--ds-border)] pt-3">
            <div className="min-w-0">
              <dt className="ds-muted text-[length:var(--ds-text-xs)]">{f("net")}</dt>
              <dd className="ds-num text-[length:var(--ds-text-lg)] font-semibold tabular-nums">{money(selected.net)}</dd>
              <dd className="ds-muted text-[length:var(--ds-text-xs)]">{f("netHint")}</dd>
            </div>
          </dl>
        </>
      ) : null}
    </section>
  );
}

interface GoodsLine extends WithdrawalLine {
  id: string;
  productLabel: string;
  warehouseLabel: string;
  unit: string;
  polywood: boolean;
  lots: { lot_id: string; qty: number }[] | null;
}

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
const emptyLine = (warehouseId: string | null, warehouseLabel: string): GoodsLine => ({
  id: newId(),
  productId: null,
  warehouseId,
  quantity: 1,
  price: 0,
  unitCost: 0,
  productLabel: "",
  warehouseLabel,
  unit: "",
  polywood: false,
  lots: null,
});

function FounderOperationDialog({
  start,
  balances,
  vatRate,
  accountCodes,
  lots,
  onClose,
  onDone,
}: {
  start: DialogStart;
  lots?: FounderLotsSlot;
  balances: readonly FounderBalance[];
  vatRate: number;
  accountCodes: Record<string, string>;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const roleCodes = useGlRoleCodes();
  const useLotsOn = lots?.useEnabled ?? noLots;
  const lotsOn = useLotsOn() && !!lots;
  const LotPicker = lots?.Picker;
  const LotAutoText = lots?.Auto;
  const { toast } = useToast();
  const g = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.${key}`, p);
  const f = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.f1c.${key}`, p);
  const money = (v: number) => formatMoney(v, locale);
  const [today] = useState(() => bakuToday());
  const [key] = useState(newId);
  const [kind, setKind] = useState<FounderKind | null>(start.kind);
  const [ownerId, setOwnerId] = useState<string | null>(start.ownerId ?? null);
  const [ownerName, setOwnerName] = useState<string>(start.ownerName ?? "");
  const [accountId, setAccountId] = useState<string | null>(null);
  const [accountName, setAccountName] = useState<string>("");
  const [accountBalance, setAccountBalance] = useState<number | null>(null);
  const [amount, setAmount] = useState(start.amount ?? "");
  const [date, setDate] = useState(today);
  const [notes, setNotes] = useState("");
  const [mode, setMode] = useState<WithdrawalMode>("sale");
  const [settle, setSettle] = useState<WithdrawalSettle>("debt");
  const [offsetFrom, setOffsetFrom] = useState<OffsetFrom | null>(start.offsetFrom ?? null);
  const [offsetTo, setOffsetTo] = useState<OffsetTo | null>(start.offsetTo ?? null);
  const [lines, setLines] = useState<GoodsLine[]>([]);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const open = openOf(balances.find((b) => b.ownerId === ownerId));
  const dir = kind ? founderCashDirection(kind) : null;
  const form = { kind, ownerId, accountId, amount, date, mode, settle, offsetFrom, offsetTo, lines };
  const errors: FounderFieldErrors = validateFounderForm(form, { accountBalance, open: ownerId ? open : null, today });
  if (!errors.lines && kind === "product_withdrawal" && lines.some((l) => l.polywood)) errors.lines = "ownerFunds.f1c.errors.polywood";
  const err = (k: keyof FounderFieldErrors) => {
    const live = (k === "amount" && amount !== "") || (k === "date" && date !== today);
    const msg = touched || live ? errors[k] : undefined;
    return msg ? t(msg) : undefined;
  };

  const previewInput = { kind: kind ?? "loan_in", amount: parseOwnerMoney(amount), mode, settle, offsetFrom, offsetTo, lines, vatRate };
  const preview: FounderJournalLine[] = kind ? founderJournalPreview(previewInput, open, roleCodes, accountId ? accountCodes[accountId] : undefined) : [];
  const totals = withdrawalTotals(lines, vatRate);
  const total = kind ? founderOperationAmount(previewInput) : 0;

  const updateLine = (id: string, patch: Partial<GoodsLine>) => setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const defaultWarehouse = lines.find((l) => l.warehouseId) ?? null;

  const submit = async () => {
    setTouched(true);
    setServerError(null);
    if (Object.keys(errors).length > 0 || !kind) return;
    setBusy(true);
    const res = await createFounderOperationAction({
      kind,
      ownerId: ownerId as string,
      accountId: dir ? accountId : null,
      amount: parseOwnerMoney(amount),
      date,
      notes,
      idempotencyKey: key,
      mode,
      settle,
      offsetFrom,
      offsetTo,
      lines: lines.map((l) => ({ productId: l.productId as string, warehouseId: l.warehouseId as string, quantity: l.quantity, price: l.price, unit: l.unit || null, lots: l.lots })),
    });
    setBusy(false);
    if (!res.success) {
      setServerError(res.error.startsWith("ownerFunds.") ? t(res.error) : res.error);
      return;
    }
    toast(g("saved", { no: res.data.docNo }), undefined, "success");
    onDone();
  };

  const kindOptions = FOUNDER_KIND_GROUPS.flatMap((grp) => grp.kinds.map((k) => ({ value: k, label: f(`kind_${k}`), meta: f(`group_${grp.group}`), hint: f(`group_${grp.group}`) })));
  const lineColumns: LineColumn<GoodsLine>[] = [
    {
      key: "product",
      header: f("colProduct"),
      width: 260,
      cell: (line, ctx) => (
        <LineProductCell
          value={line.productId}
          selectedLabel={line.productLabel || undefined}
          placeholder={f("pickProduct")}
          ctx={ctx}
          where={{ is_service: false }}
          autoOpen={!line.productId}
          onChange={(id, record) => {
            const r = (record ?? {}) as Record<string, unknown>;
            const buy = Number(r.buy_price);
            const sell = Number(r.sell_price);
            updateLine(line.id, {
              productId: id,
              productLabel: [r.code, r.name].filter((x) => typeof x === "string" && x).join(" · "),
              unit: typeof r.unit === "string" ? r.unit : "",
              unitCost: Number.isFinite(buy) ? buy : 0,
              price: line.price > 0 ? line.price : Number.isFinite(sell) ? sell : 0,
              polywood: r.inventory_mode === "polywood",
              lots: null,
            });
          }}
        />
      ),
    },
    {
      key: "warehouse",
      header: f("colWarehouse"),
      width: 180,
      cell: (line, ctx) =>
        ctx.editable ? (
          <EntityLookup
            entity="warehouse"
            value={line.warehouseId}
            selectedLabel={line.warehouseLabel || undefined}
            size="sm"
            width="full"
            inlineAdd={false}
            allowCreate={false}
            clearable={false}
            placeholder={f("pickWarehouse")}
            invalid={ctx.invalid}
            className="ds-line-lookup"
            aria-label={ctx.label}
            onChange={(id, row) => updateLine(line.id, { warehouseId: id, warehouseLabel: row ? String(row.name ?? "") : "", lots: null })}
          />
        ) : (
          <LineText>{line.warehouseLabel || "—"}</LineText>
        ),
    },
    {
      key: "quantity",
      header: f("colQty"),
      type: "number",
      width: 110,
      error: (line) => (line.quantity > 0 ? null : t("ownerFunds.f1c.errors.linesRequired")),
      cell: (line, ctx) => <LineNumberCell ctx={ctx} value={line.quantity} suffix={line.unit || null} onChange={(v) => updateLine(line.id, { quantity: v ?? 0 })} />,
    },
    {
      key: "price",
      header: f("colPrice"),
      type: "money",
      width: 130,
      cell: (line, ctx) => <LineNumberCell ctx={ctx} value={line.price} onChange={(v) => updateLine(line.id, { price: v ?? 0 })} />,
    },
    {
      key: "amount",
      header: f("colAmount"),
      type: "money",
      cell: (line) => <LineText>{money(Math.round(line.quantity * line.price * 100) / 100)}</LineText>,
      total: <LineText>{money(totals.net)}</LineText>,
    },
    ...(lotsOn && LotPicker && LotAutoText
      ? [
          {
            key: "lots",
            header: t("lots.picker.column"),
            width: 220,
            cell: (line: GoodsLine, ctx: LineCellContext) =>
              line.productId && line.warehouseId ? (
                <LotPicker
                  productId={line.productId}
                  warehouseId={line.warehouseId}
                  quantity={Number(line.quantity) || 0}
                  unit={line.unit}
                  value={(line.lots ?? []).map((l) => ({ lotId: l.lot_id, qty: Number(l.qty) || 0 }))}
                  onChange={(next) => updateLine(line.id, { lots: next ? next.map((c) => ({ lot_id: c.lotId, qty: c.qty })) : null })}
                  label={ctx.label}
                  invalid={ctx.invalid}
                />
              ) : (
                <LotAutoText />
              ),
          } as LineColumn<GoodsLine>,
        ]
      : []),
  ];

  const previewColumns: StandardColumn<FounderJournalLine & { i: number }>[] = [
    { key: "dt", header: f("colDebit"), type: "code", width: 100, cell: (l) => <span className="ds-mono">{l.debit > 0 ? l.code || "—" : ""}</span> },
    { key: "kt", header: f("colCredit"), type: "code", width: 100, cell: (l) => <span className="ds-mono">{l.credit > 0 ? l.code || "—" : ""}</span> },
    { key: "memo", header: f("previewMemo"), cell: (l) => f(`memo_${l.memo}`) },
    { key: "amount", header: g("amount"), type: "money", cell: (l) => money(l.debit || l.credit) },
  ];

  const split =
    kind === "drawing" && parseOwnerMoney(amount) > 0 && open.loanPayable > 0
      ? (() => {
          const s = drawingSplit(parseOwnerMoney(amount), open);
          return f("drawingSplit", { loan: money(s.loanPart), rest: money(s.drawingPart) });
        })()
      : kind === "capital_in" && parseOwnerMoney(amount) > 0 && open.capitalUnpaid > 0
        ? (() => {
            const s = capitalSplit(parseOwnerMoney(amount), open);
            return f("capitalSplit", { unpaid: money(s.unpaidPart), extra: money(s.newPart) });
          })()
        : null;
  const warnings = founderWarnings(kind);

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size={kind === "product_withdrawal" ? "lg" : "md"}
      title={g("dialogTitle")}
      description={kind ? f(`help_${kind}`) : g("dialogDescription")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy}>
            {g("submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={g("kind")} required error={err("kind")}>
          {({ id }) => <Combobox id={id} value={kind} labels={comboboxLabels(t)} options={kindOptions} onChange={(v) => setKind((v as FounderKind | null) ?? null)} />}
        </Field>
        {kind ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={f("founder")} required error={err("owner")}>
                {({ id, describedBy, invalid }) => (
                  <EntityLookup
                    id={id}
                    entity="partner"
                    value={ownerId}
                    selectedLabel={ownerName || undefined}
                    required
                    invalid={invalid}
                    aria-describedby={describedBy}
                    createDefaults={{ legal: false }}
                    onChange={(next, row) => {
                      setOwnerId(next);
                      setOwnerName(row ? String(row.full_name || row.company_name || row.name || "") : "");
                    }}
                  />
                )}
              </Field>
              {dir ? (
                <Field label={g("account")} required error={err("account")} hint={accountBalance !== null ? g("available", { amount: money(accountBalance) }) : undefined}>
                  {({ id, describedBy, invalid }) => (
                    <EntityLookup
                      id={id}
                      entity="account"
                      value={accountId}
                      selectedLabel={accountName || undefined}
                      required
                      invalid={invalid}
                      aria-describedby={describedBy}
                      onChange={(next, row) => {
                        setAccountId(next);
                        setAccountName(row ? String(row.name ?? "") : "");
                        const b = row ? Number(row.balance) : NaN;
                        setAccountBalance(Number.isFinite(b) ? b : null);
                      }}
                    />
                  )}
                </Field>
              ) : (
                <Field label={g("date")} required error={err("date")}>
                  {({ id, describedBy, invalid }) => <DateField id={id} value={date} locale={locale} labels={dateFieldLabels(t)} invalid={invalid} aria-describedby={describedBy} onChange={(v) => setDate(v || "")} />}
                </Field>
              )}
            </div>
            {kind === "offset" ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={f("offsetFrom")} required error={err("offsetFrom")} hint={offsetFrom && ownerId ? f("openBalance", { amount: money(offsetOpen(open, offsetFrom)) }) : undefined}>
                  {({ id }) => (
                    <Combobox id={id} value={offsetFrom} labels={comboboxLabels(t)} options={OFFSET_FROM.map((k) => ({ value: k, label: f(`from_${k}`), meta: ownerId ? money(offsetOpen(open, k)) : undefined }))} onChange={(v) => setOffsetFrom((v as OffsetFrom | null) ?? null)} />
                  )}
                </Field>
                <Field label={f("offsetTo")} required error={err("offsetTo")} hint={offsetTo && ownerId ? f("openBalance", { amount: money(offsetOpen(open, offsetTo)) }) : undefined}>
                  {({ id }) => (
                    <Combobox id={id} value={offsetTo} labels={comboboxLabels(t)} options={OFFSET_TO.map((k) => ({ value: k, label: f(`to_${k}`), meta: ownerId ? money(offsetOpen(open, k)) : undefined }))} onChange={(v) => setOffsetTo((v as OffsetTo | null) ?? null)} />
                  )}
                </Field>
              </div>
            ) : null}
            {kind === "product_withdrawal" ? (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label={f("mode")} required hint={mode === "free" ? f("freeHint") : undefined}>
                    {({ id }) => (
                      <Combobox id={id} value={mode} clearable={false} labels={comboboxLabels(t)} options={(["sale", "free"] as const).map((m) => ({ value: m, label: f(`mode_${m}`) }))} onChange={(v) => setMode((v as WithdrawalMode | null) ?? "sale")} />
                    )}
                  </Field>
                  {mode === "sale" ? (
                    <Field label={f("settle")} hint={settle !== "debt" ? f("settleHint", { amount: money(settlementAmount(total, settle, open)) }) : undefined}>
                      {({ id }) => (
                        <Combobox
                          id={id}
                          value={settle}
                          clearable={false}
                          labels={comboboxLabels(t)}
                          options={(["debt", "loan", "dividend"] as const).map((s) => ({
                            value: s,
                            label: f(`settle_${s}`),
                            meta: s === "loan" && ownerId ? money(open.loanPayable) : s === "dividend" && ownerId ? money(open.dividendsPayable) : undefined,
                          }))}
                          onChange={(v) => setSettle((v as WithdrawalSettle | null) ?? "debt")}
                        />
                      )}
                    </Field>
                  ) : null}
                </div>
                <section aria-label={f("linesTitle")} className="flex flex-col gap-2">
                  <h3 className="text-[length:var(--ds-text-sm)] font-semibold">{f("linesTitle")}</h3>
                  <LineGrid<GoodsLine>
                    id="founder-withdrawal-lines"
                    label={f("linesTitle")}
                    lines={lines}
                    lineKey={(l) => l.id}
                    lineLabel={(l, i) => l.productLabel || `#${i + 1}`}
                    labels={{ ...lineGridLabels(t), empty: f("emptyLines") }}
                    onAddLine={() => setLines((prev) => [...prev, emptyLine(defaultWarehouse?.warehouseId ?? null, defaultWarehouse?.warehouseLabel ?? "")])}
                    onRemove={(index) => setLines((prev) => prev.filter((_, i) => i !== index))}
                    columns={lineColumns}
                  />
                  {touched && errors.lines ? (
                    <p role="alert" className="ds-text-danger text-[length:var(--ds-text-xs)]">
                      {t(errors.lines)}
                    </p>
                  ) : null}
                  <dl className="grid grid-cols-3 gap-x-4 text-[length:var(--ds-text-sm)]">
                    <div>
                      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{f("totalNet")}</dt>
                      <dd className="ds-num tabular-nums">{money(totals.net)}</dd>
                    </div>
                    <div>
                      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{f("totalVat", { rate: vatRate })}</dt>
                      <dd className="ds-num tabular-nums">{money(totals.vat)}</dd>
                    </div>
                    <div>
                      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{f("totalSum")}</dt>
                      <dd className="ds-num font-semibold tabular-nums">{money(total)}</dd>
                    </div>
                  </dl>
                </section>
              </>
            ) : null}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {kind !== "product_withdrawal" ? (
                <Field
                  label={g("amount")}
                  required
                  error={err("amount")}
                  hint={kind === "offset" && offsetFrom && offsetTo && ownerId ? f("offsetLimit", { amount: money(offsetLimit(open, offsetFrom, offsetTo)) }) : undefined}
                >
                  {({ id, describedBy, invalid }) => (
                    <input id={id} className="ds-input ds-mono w-full tabular-nums" inputMode="decimal" placeholder="0.00" value={amount} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => setAmount(e.target.value)} />
                  )}
                </Field>
              ) : null}
              {dir ? (
                <Field label={g("date")} required error={err("date")}>
                  {({ id, describedBy, invalid }) => <DateField id={id} value={date} locale={locale} labels={dateFieldLabels(t)} invalid={invalid} aria-describedby={describedBy} onChange={(v) => setDate(v || "")} />}
                </Field>
              ) : null}
            </div>
            <Field label={g("notes")}>
              {({ id }) => <textarea id={id} className="ds-input w-full" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}
            </Field>
            {split ? (
              <p className="ds-muted text-[length:var(--ds-text-xs)]" role="note">
                {split}
              </p>
            ) : null}
            {warnings.map((w) => (
              <p key={w} role="note" className="flex items-start gap-2 text-[length:var(--ds-text-sm)]">
                <Chip tone="warning">{f("warnTitle")}</Chip>
                <span>{t(w)}</span>
              </p>
            ))}
            <section aria-label={f("previewTitle")} className="flex flex-col gap-2">
              <h3 className="text-[length:var(--ds-text-sm)] font-semibold">{f("previewTitle")}</h3>
              <StandardGrid<FounderJournalLine & { i: number }>
                id="founder-journal-preview"
                label={f("previewTitle")}
                rows={preview.map((l, i) => ({ ...l, i }))}
                rowKey={(l) => String(l.i)}
                empty={f("previewEmpty")}
                columns={previewColumns}
              />
              {kind === "product_withdrawal" && lines.length ? <p className="ds-muted text-[length:var(--ds-text-xs)]">{f("costEstimate")}</p> : null}
            </section>
          </>
        ) : null}
        {serverError ? (
          <p role="alert" className="ds-text-danger text-[length:var(--ds-text-sm)]">
            {serverError}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function FounderOperationDrawer({ op, canManage, onClose, onChanged }: { op: FounderOperation | null; canManage: boolean; onClose: () => void; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const g = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.${key}`, p);
  const f = (key: string, p?: Record<string, string | number>) => t(`ownerFunds.f1c.${key}`, p);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const cancel = async () => {
    if (!op) return;
    if (reason.trim().length < 3) {
      setReasonError(g("errors.reasonRequired"));
      return;
    }
    setBusy(true);
    const r = await cancelOwnerOperationAction(op.id, reason);
    setBusy(false);
    if (!r.success) {
      setReasonError(r.error.startsWith("ownerFunds.") ? t(r.error) : r.error);
      return;
    }
    setAsking(false);
    setReason("");
    toast(g("cancelled"), undefined, "success");
    onChanged();
  };

  const fact = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-0.5">
      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{label}</dt>
      <dd className="text-[length:var(--ds-text-sm)]">{value}</dd>
    </div>
  );

  return (
    <>
      <Drawer
        open={!!op}
        onOpenChange={(next) => (next ? undefined : onClose())}
        title={op ? `${op.docNo} — ${f(`kind_${op.kind}`)}` : ""}
        labels={{ close: t("common.close") }}
        footer={
          op && op.status === "posted" && canManage ? (
            <Button variant="secondary" icon={Ban} onClick={() => setAsking(true)}>
              {g("cancel")}
            </Button>
          ) : undefined
        }
      >
        {op ? (
          <dl className="grid grid-cols-2 gap-3">
            {fact(g("colStatus"), <Chip tone={op.status === "posted" ? "success" : "neutral"}>{g(`status_${op.status}`)}</Chip>)}
            {fact(g("date"), formatGridDate(op.docDate))}
            {fact(f("founder"), op.ownerName)}
            {fact(g("account"), op.accountId ? op.accountName : "—")}
            {fact(g("amount"), formatMoney(op.amount, locale))}
            {fact(g("ledger"), <span className="ds-mono">{`${f("colDebit")} ${op.debitCodes || "—"} / ${f("colCredit")} ${op.creditCodes || "—"}`}</span>)}
            {op.mode ? fact(f("mode"), f(`mode_${op.mode}`)) : null}
            {op.settle ? fact(f("settle"), `${f(`settle_${op.settle}`)}${op.settledAmount ? ` — ${formatMoney(op.settledAmount, locale)}` : ""}`) : null}
            {op.offsetFrom && op.offsetTo ? fact(f("offsetFrom"), `${f(`from_${op.offsetFrom}`)} ↔ ${f(`to_${op.offsetTo}`)}`) : null}
            {fact(g("createdBy"), `${op.createdByName ?? "—"}, ${formatGridDateTime(op.createdAt)}`)}
            {fact(g("notes"), op.notes ?? "—")}
            {op.status === "cancelled"
              ? fact(g("cancelledLabel"), g("cancelledInfo", { when: op.cancelledAt ? formatGridDateTime(op.cancelledAt) : "—", who: op.cancelledByName ?? "—", reason: op.cancelReason ?? "—" }))
              : null}
          </dl>
        ) : null}
      </Drawer>
      <Dialog
        open={asking}
        onOpenChange={(next) => (next ? undefined : setAsking(false))}
        size="sm"
        title={g("cancelTitle", { no: op?.docNo ?? "" })}
        description={g("cancelHelp")}
        labels={{ close: t("common.close") }}
        busy={busy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAsking(false)} disabled={busy}>
              {t("common.close")}
            </Button>
            <Button variant="danger" icon={Ban} onClick={() => void cancel()} loading={busy}>
              {g("cancel")}
            </Button>
          </>
        }
      >
        <Field label={g("cancelReason")} required error={reasonError ?? undefined}>
          {({ id, describedBy, invalid }) => (
            <textarea
              id={id}
              className="ds-input w-full"
              rows={3}
              maxLength={500}
              value={reason}
              aria-describedby={describedBy}
              aria-invalid={invalid || undefined}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonError(null);
              }}
            />
          )}
        </Field>
      </Dialog>
    </>
  );
}
