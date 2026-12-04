"use server";

import { serverT } from "@/i18n/server";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import {
  recordSalePaymentWithClient,
  type RecordSalePaymentInput,
} from "../lib/recordSalePayment";

export async function recordSalePaymentAction(
  input: RecordSalePaymentInput
): Promise<{ success: boolean; error?: string }> {
  try {
    const client = await createSupabaseServerClient();
    return await recordSalePaymentWithClient(client, input);
  } catch (error) {
    console.error("PAYMENT_SUBMIT_ERROR:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : (await serverT())("paymentDialog.failed"),
    };
  }
}
