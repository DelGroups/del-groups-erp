"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/components/auth/AuthProvider";
import { LineNumberCell, type LineCellContext, type LineUnits, type NewUnitItem } from "@/components/line-grid";
import { LookupScope } from "@/components/lookups";
import { Button, Combobox, Dialog, Field } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { dialogLabels } from "@/i18n/uiUnifiedLabels";
import { IMPORT_UNITS } from "@/lib/products/productPriceUnits";
import { anyUnits, baseUnit, hasUnitRules, quantityInBase, quantityInUnit, sameUnit, unitFactorValue, unitsOf } from "@/lib/products/productUnits";
import { addProductUnit, useProductUnits } from "@/lib/products/productUnitsData";
import { measureUnit, type CutProduct } from "@/lib/pieces/cutProduct";
import { cutOwnUnits, cutUnitsAllowed } from "@/lib/pieces/cutUnits";

export interface UnitOwner extends CutProduct {
  id: string;
  name?: string | null;
  unit?: string | null;
  is_service?: boolean | null;
  is_dimensional?: boolean | null;
  inventory_mode?: string | null;
}

/** UNITS-CUT: the unit a new one is counted in: metres for a product cut by length, else its own unit. */
function ownerBase(product: UnitOwner): string {
  return cutUnitsAllowed(product) ? measureUnit(product) : baseUnit(product);
}

/**
 * "+ New unit" in the unit list of a document line: a small dialog (1 Box = 12 pieces) that saves the unit to the
 * product and puts it on the line; nothing typed in the form is lost. Only for people who may edit products, and
 * only for products with unit rules (not services), and products cut by length (UNITS-CUT: 1 Rulon = 100 m).
 * `onCreated` runs when the new unit is already among the product's units.
 */
export function useNewUnit(onCreated: (key: string, unit: string) => void): {
  newUnit: (key: string, product: UnitOwner | null | undefined) => NewUnitItem | undefined;
  dialog: React.ReactNode;
} {
  const { t } = useI18n();
  const { can, isAdmin } = useAuth();
  const map = useProductUnits();
  const [asking, setAsking] = useState<{ key: string; product: UnitOwner } | null>(null);
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<{ key: string; productId: string; unit: string } | null>(null);
  const latest = useRef(onCreated);
  useEffect(() => {
    latest.current = onCreated;
  });
  useEffect(() => {
    if (made && map?.get(made.productId)?.some((u) => u.unit === made.unit)) {
      latest.current(made.key, made.unit);
    }
    // Once per unit made; the store has it before `made` is set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [made]);

  const allowed = map !== null && (isAdmin || can("can_manage_products"));
  return {
    newUnit: (key, product) =>
      allowed && product?.id && (hasUnitRules(product) || cutUnitsAllowed(product))
        ? {
            label: t("products.units.newUnit"),
            onSelect: () => {
              setAsking({ key, product });
              setOpen(true);
            },
          }
        : undefined,
    dialog: asking ? (
      <NewUnitDialog
        key={`${asking.key}:${asking.product.id}`}
        open={open}
        product={asking.product}
        taken={[...(map?.get(asking.product.id)?.map((u) => u.unit) ?? []), ...(cutUnitsAllowed(asking.product) ? cutOwnUnits(asking.product) : [])]}
        onOpenChange={setOpen}
        onSaved={(unit) => {
          setOpen(false);
          setMade({ key: asking.key, productId: asking.product.id, unit });
        }}
      />
    ) : null,
  };
}

function NewUnitDialog({ open, product, taken, onOpenChange, onSaved }: { open: boolean; product: UnitOwner; taken: readonly string[]; onOpenChange: (open: boolean) => void; onSaved: (unit: string) => void }) {
  const { t, locale } = useI18n();
  const base = ownerBase(product);
  const [unit, setUnit] = useState("");
  const [factor, setFactor] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const options = IMPORT_UNITS.filter((u) => !sameUnit(u, base) && !taken.some((x) => sameUnit(x, u)));
  const choices = unit && !options.some((u) => u === unit) ? [unit, ...options] : options;

  const save = async () => {
    if (saving) return;
    const value = unitFactorValue(factor);
    if (!unit) return setError(t("products.units.issues.unitMissing"));
    if (sameUnit(unit, base) || taken.some((u) => sameUnit(u, unit))) return setError(t("products.units.newTwice", { unit }));
    if (!value) return setError(t("products.units.issues.factorMissing"));
    setSaving(true);
    setError(null);
    const failed = await addProductUnit(product.id, { unit, factor: value, forPurchase: true, forSale: true });
    setSaving(false);
    if (failed) return setError(t("products.units.newFailed", { message: failed }));
    toast.success(`1 ${unit} = ${value} ${base}`);
    setUnit("");
    setFactor("");
    onSaved(unit);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={t("products.units.newTitle", { product: product.name ?? "" })}
      description={t("products.units.newHint", { base })}
      labels={dialogLabels(t)}
      busy={saving}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {t("products.units.newSave")}
          </Button>
        </>
      }
    >
      <div
        className="flex items-end gap-2"
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.name === "unit-factor") {
            e.preventDefault();
            void save();
          }
        }}
      >
        <span className="pb-2" aria-hidden>
          1
        </span>
        <div className="min-w-0 flex-1">
          <Field label={t("products.units.unit")}>
            {() => (
              <LookupScope>
                <Combobox
                  value={unit || null}
                  onChange={(next) => setUnit(next ?? "")}
                  options={choices.map((u) => ({ value: u, label: u }))}
                  labels={{ ...comboboxLabels(t), placeholder: t("products.units.choose") }}
                  locale={locale}
                  clearable={false}
                  width="full"
                  aria-label={t("products.units.unit")}
                  footer={({ query, close }) => {
                    const text = query.trim().slice(0, 40);
                    return text && !choices.some((u) => sameUnit(u, text)) ? (
                      <button
                        type="button"
                        className="ds-btn ds-btn-sm ds-btn-ghost w-full justify-start"
                        onClick={() => {
                          setUnit(text);
                          close();
                        }}
                      >
                        {t("imports.useUnit", { unit: text })}
                      </button>
                    ) : null;
                  }}
                />
              </LookupScope>
            )}
          </Field>
        </div>
        <span className="pb-2" aria-hidden>
          =
        </span>
        <div className="w-28">
          <Field label={base}>
            {({ id }) => <input id={id} name="unit-factor" type="text" inputMode="decimal" className="ds-input w-full text-right tabular-nums" value={factor} onChange={(e) => setFactor(e.target.value)} />}
          </Field>
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-sm" style={{ color: "var(--ds-danger)" }}>
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

/**
 * The quantity cell of a form that keeps its lines in the product's own unit (transfer, consignment, opening
 * balance…): the unit next to the number can be changed, and what is typed is converted.
 */
export function LineProductQuantityCell({
  ctx,
  product,
  value,
  max,
  onChange,
  disabled,
  placeholder,
}: {
  ctx: LineCellContext;
  product: UnitOwner | null | undefined;
  /** In the product's unit, like `max` and what onChange gets. */
  value: number | null;
  max?: number;
  onChange: (value: number | null) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const { t } = useI18n();
  const map = useProductUnits();
  const [chosen, setChosen] = useState<{ productId: string; unit: string } | null>(null);
  const units = unitsOf(product, map);
  const base = product?.id ? baseUnit(product) : null;
  const options = product && units ? anyUnits(product, units) : [];
  const unit = chosen && chosen.productId === product?.id && options.includes(chosen.unit) ? chosen.unit : base;
  const factor = (unit !== base && units?.find((u) => u.unit === unit)?.factor) || 1;
  const shown = value === null || factor === 1 ? value : quantityInUnit(value, factor);
  // The number on the screen stays; it is now that many of the other unit.
  const choose = (next: string) => {
    if (!product) return;
    setChosen({ productId: product.id, unit: next });
    const nextFactor = units?.find((u) => u.unit === next)?.factor ?? 1;
    if (shown !== null && nextFactor !== factor) onChange(quantityInBase(shown, nextFactor));
  };
  const { newUnit, dialog } = useNewUnit((_key, next) => choose(next));
  const picker: LineUnits | undefined =
    product && units
      ? { options, label: t("products.units.unit"), onChange: choose, newUnit: newUnit(product.id, product) }
      : undefined;
  return (
    <>
      <LineNumberCell
        ctx={ctx}
        value={shown}
        max={max === undefined || factor === 1 ? max : quantityInUnit(max, factor)}
        suffix={base ? unit : null}
        units={picker}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(next) => onChange(next === null || factor === 1 ? next : quantityInBase(next, factor))}
      />
      {dialog}
    </>
  );
}
