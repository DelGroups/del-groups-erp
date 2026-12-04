"use client";

import { useCallback, useEffect, useState } from "react";
import type { InvoicePrintData, PrintMode } from "@/lib/print/types";
import { useVatUnifiedOn } from "@/components/invoices/VatUnifiedFlag";
import { contractRefText } from "@/lib/finance/contractRef";
import { fetchContractById } from "@/modules/contracts";

export interface InvoicePrintPayload {
  data: InvoicePrintData;
  mode: PrintMode;
}

export function useInvoicePrint() {
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingData, setPendingData] = useState<InvoicePrintData | null>(null);
  const [printPayload, setPrintPayload] = useState<InvoicePrintPayload | null>(null);
  // VAT-U3: with VAT_UNIFIED there is one print (company block, net / VAT / total): no choice asked.
  const vatUnified = useVatUnifiedOn();

  const requestPrint = useCallback(
    (data: InvoicePrintData) => {
      if (vatUnified) {
        // VAT-U4: the linked contract's number and date, looked up when the caller only knows its id.
        if (data.contractId && data.contractRef === undefined) {
          void fetchContractById(data.contractId).then((contract) =>
            setPrintPayload({ data: { ...data, vatUnified: true, contractRef: contractRefText(contract) }, mode: "official" })
          );
          return;
        }
        setPrintPayload({ data: { ...data, vatUnified: true }, mode: "official" });
        return;
      }
      if (data.isOfficial) {
        setPrintPayload({ data, mode: "official" });
        return;
      }
      setPendingData(data);
      setModalOpen(true);
    },
    [vatUnified]
  );

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setPendingData(null);
  }, []);

  const confirmPrint = useCallback(
    (mode: PrintMode) => {
      if (!pendingData) return;
      const effectiveMode: PrintMode = pendingData.isOfficial ? "official" : mode;
      setPrintPayload({ data: pendingData, mode: effectiveMode });
      setModalOpen(false);
      setPendingData(null);
    },
    [pendingData]
  );

  useEffect(() => {
    if (!printPayload) return;

    const timer = window.setTimeout(() => {
      window.print();
    }, 200);

    const onAfterPrint = () => setPrintPayload(null);
    window.addEventListener("afterprint", onAfterPrint);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", onAfterPrint);
    };
  }, [printPayload]);

  return {
    modalOpen,
    pendingData,
    printPayload,
    requestPrint,
    closeModal,
    confirmPrint,
  };
}
