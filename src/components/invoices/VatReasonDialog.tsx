"use client";

import React, { useState } from "react";
import { Modal } from "@/components/ui/modal";
import { Alert } from "@/components/ui/alert";
import Button from "@/components/ui/button";
import { useI18n } from "@/i18n/I18nProvider";

/**
 * VAT-U1: asks why a sales invoice (or one of its lines) goes without VAT. The reason is required and is
 * stored on the invoice (sales.vat_override_reason). Mounted only while open.
 */
export default function VatReasonDialog({
  initialReason,
  onCancel,
  onConfirm,
  kind = "sale",
}: {
  /** VAT-U2: a purchase invoice uses the supplier wording. */
  kind?: "sale" | "purchase";
  initialReason?: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const { t } = useI18n();
  const words = kind === "purchase" ? "invoice.vatUnified.purchase" : "invoice.vatUnified";
  const [reason, setReason] = useState(initialReason ?? "");
  const trimmed = reason.trim();

  return (
    <Modal
      open
      onOpenChange={(next) => (next ? undefined : onCancel())}
      title={t(`${words}.reasonTitle`)}
      className="max-w-md"
      footer={
        <>
          <Button appearance="outline" color="secondary" size="sm" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button color="primary" size="sm" disabled={!trimmed} onClick={() => onConfirm(trimmed)}>
            {t("invoice.vatUnified.reasonConfirm")}
          </Button>
        </>
      }
    >
      <Alert variant="warning" className="mb-3">
        {t(`${words}.reasonWarning`)}
      </Alert>
      <label className="erp-label" htmlFor="vat-reason">
        {t("invoice.vatUnified.reason")}
      </label>
      <textarea
        id="vat-reason"
        rows={3}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={t(`${words}.reasonPlaceholder`)}
        className="app-input w-full resize-none text-sm"
      />
    </Modal>
  );
}
