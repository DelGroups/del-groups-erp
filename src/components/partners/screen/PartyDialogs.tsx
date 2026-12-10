"use client";

import React, { useState } from "react";
import { Button, Combobox, Dialog, Drawer, Field, FormGrid } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { dialogLabels } from "@/i18n/uiUnifiedLabels";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { updatePartyAction } from "@/lib/actions/partyScreen";
import {
  canEditIdentity,
  IDENTITY_FIELDS,
  PARTY_PRICE_TIERS,
  partyForm,
  partyFormChanges,
  partyPatchError,
  type Party,
  type PartyEntityType,
  type PartyForm,
  type PartyPriceTier,
} from "@/lib/partners/partyScreen";
import { addPartyContact, CONTACT_KINDS, type ContactKind } from "./data";

/** Edits the card; the fields of records this user may not manage are read-only. */
export function EditPartyDrawer({ party, may, onClose, onSaved }: { party: Party; may: { customers: boolean; suppliers: boolean }; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [before] = useState(() => partyForm(party));
  const [form, setForm] = useState(before);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const identity = canEditIdentity(party, may);
  const changes = partyFormChanges(before, form);
  const wrong = partyPatchError(changes);
  const set = (patch: Partial<PartyForm>) => setForm((f) => ({ ...f, ...patch }));

  const save = async () => {
    if (busy || wrong || !Object.keys(changes).length) return;
    setBusy(true);
    setError(null);
    const r = await updatePartyAction(party.id, changes);
    setBusy(false);
    if (r.success) onSaved();
    else setError(r.error);
  };

  const input = (key: Exclude<keyof PartyForm, "entityType" | "priceTier">, opts: { span?: 1 | 2; required?: boolean; max?: number; type?: string; inputMode?: "numeric" | "decimal" } = {}) => (
    <Field label={t(`partyScreen.edit.${key}`)} span={opts.span} required={opts.required} error={wrong === key ? t(`partyScreen.edit.errors.${key}`) : null}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          aria-required={opts.required || undefined}
          type={opts.type ?? "text"}
          inputMode={opts.inputMode}
          className="ds-input"
          value={form[key]}
          maxLength={opts.max ?? 200}
          disabled={busy || (!identity && IDENTITY_FIELDS.includes(key))}
          onChange={(e) => set({ [key]: e.target.value })}
        />
      )}
    </Field>
  );

  return (
    <Drawer
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={t("partyScreen.edit.title")}
      description={identity ? t("partyScreen.edit.hint") : t("partyScreen.edit.locked")}
      labels={dialogLabels(t)}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={!!wrong || !Object.keys(changes).length} onClick={() => void save()}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <FormGrid columns={2}>
          {input("name", { span: 2, required: true })}
          {input("companyName", { span: 2 })}
          <Field label={t("partyScreen.edit.entityType")}>
            {({ id }) => (
              <Combobox
                id={id}
                value={form.entityType}
                onChange={(v) => v && set({ entityType: v as PartyEntityType })}
                options={(["legal", "physical"] as const).map((v) => ({ value: v, label: t(`partyScreen.types.${v}`) }))}
                labels={comboboxLabels(t)}
                clearable={false}
                disabled={busy || !identity}
                width="full"
              />
            )}
          </Field>
          {input("voen", { max: 20, inputMode: "numeric" })}
          {input("phone", { max: 40, type: "tel" })}
          {input("email", { max: 120, type: "email" })}
          {input("address", { span: 2 })}
          {input("directorName", { max: 120 })}
          <Field label={t("partyScreen.edit.priceTier")}>
            {({ id }) => (
              <Combobox
                id={id}
                value={form.priceTier}
                onChange={(v) => v && set({ priceTier: v as PartyPriceTier })}
                options={PARTY_PRICE_TIERS.map((v) => ({ value: v, label: t(`partyScreen.priceTiers.${v}`) }))}
                labels={comboboxLabels(t)}
                clearable={false}
                disabled={busy || !identity}
                width="full"
              />
            )}
          </Field>
          {input("bankName")}
          {input("iban", { max: 60 })}
          {input("creditLimit", { max: 15, inputMode: "decimal" })}
          {input("paymentTermsDays", { max: 4, inputMode: "numeric" })}
        </FormGrid>
        {error ? (
          <p className="ds-field-error mt-3" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Drawer>
  );
}

export function AddContactDialog({ partyId, onClose, onSaved }: { partyId: string; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<ContactKind>("person");
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const [primary, setPrimary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await addPartyContact(partyId, { kind, value, label, isPrimary: primary });
      onSaved();
    } catch {
      setError(t("partyScreen.contacts.failed"));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={t("partyScreen.contacts.addTitle")}
      labels={dialogLabels(t)}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={!value.trim()} onClick={() => void save()}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <FormGrid columns={2}>
          <Field label={t("partyScreen.contacts.kind")}>
            {({ id }) => (
              <Combobox
                id={id}
                value={kind}
                onChange={(v) => v && setKind(v as ContactKind)}
                options={CONTACT_KINDS.map((k) => ({ value: k, label: t(`partyScreen.contacts.kinds.${k}`) }))}
                labels={comboboxLabels(t)}
                clearable={false}
                width="full"
              />
            )}
          </Field>
          <Field label={t("partyScreen.contacts.value")} required>
            {({ id }) => <input id={id} className="ds-input" aria-required value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} />}
          </Field>
          <Field label={t("partyScreen.contacts.note")} span={2} hint={t("partyScreen.contacts.noteHint")} error={error}>
            {({ id, describedBy }) => <input id={id} aria-describedby={describedBy} className="ds-input" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />}
          </Field>
          <label className="flex min-h-6 items-center gap-2">
            <input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)} />
            {t("partyScreen.contacts.primary")}
          </label>
        </FormGrid>
      </form>
    </Dialog>
  );
}
