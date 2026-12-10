"use client";

import { useState } from "react";
import { Field, useToast } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { saveLineBatchesAction } from "../actions/lineBatches";
import type { ImportProduct, ShipmentDraft } from "../lib/shipment";
import { SideDrawer } from "./SideDrawer";

/** The manufacturer batch numbers of a posted shipment, corrected without touching anything else. */
export function LineBatchDrawer({
  draft,
  products,
  onClose,
  onSaved,
}: {
  draft: ShipmentDraft;
  products: ReadonlyMap<string, ImportProduct>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const [batches, setBatches] = useState<Record<string, string>>(() => Object.fromEntries(draft.lines.map((l) => [l.key, l.lot?.supplierBatchNo ?? ""])));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const changes = draft.lines
    .filter((l) => (batches[l.key] ?? "").trim() !== (l.lot?.supplierBatchNo ?? ""))
    .map((l) => ({ lineId: l.key, supplierBatchNo: (batches[l.key] ?? "").trim() || null }));

  const save = async () => {
    if (!draft.id || saving) return;
    setSaving(true);
    const r = await saveLineBatchesAction(draft.id, changes, reason);
    setSaving(false);
    if (!r.success) {
      toast(t("imports.errors.saveFailed"), t(r.error), "error");
      return;
    }
    toast(t("imports.batch.saved", { count: r.data.lots }), undefined, "success");
    onSaved();
    onClose();
  };

  return (
    <SideDrawer
      title={t("imports.batch.title")}
      description={t("imports.batch.hint")}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="ds-btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="button" className="ds-btn ds-btn-primary" disabled={saving || changes.length === 0} onClick={() => void save()}>
            {saving ? t("common.saving") : t("common.save")}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {draft.lines.map((l, i) => {
          const p = products.get(l.productId);
          return (
            <Field key={l.key} label={p ? `${i + 1}. ${p.code} · ${p.name}` : String(i + 1)}>
              {({ id }) => (
                <input id={id} className="ds-input ds-mono w-full" maxLength={80} value={batches[l.key] ?? ""} onChange={(e) => setBatches((b) => ({ ...b, [l.key]: e.target.value }))} />
              )}
            </Field>
          );
        })}
        <Field label={t("imports.batch.reason")}>
          {({ id }) => <input id={id} className="ds-input w-full" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </div>
    </SideDrawer>
  );
}
