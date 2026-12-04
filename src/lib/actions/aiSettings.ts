"use server";
import { serverT } from "@/i18n/server";

import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { catchActionError, type ActionResult } from "@/lib/supabase/actionResult";
import {
  N8N_AI_CONFIG_KEY,
  normalizeN8nWebhookUrl,
  parseN8nAiConfig,
  toPublicN8nConfig,
  validateN8nWebhookUrl,
  type N8nAiPublicConfig,
} from "@/lib/ai/n8nConfig";

export async function getN8nAiConfigAction(): Promise<ActionResult<N8nAiPublicConfig>> {
  try {
    await requirePermissionAction("can_manage_settings", { module: "ai" });
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin
      .from("system_settings")
      .select("value")
      .eq("key", N8N_AI_CONFIG_KEY)
      .maybeSingle();
    if (error) return { success: false, error: error.message };
    return { success: true, data: toPublicN8nConfig(parseN8nAiConfig(data?.value)) };
  } catch (err) {
    return catchActionError(err, (await serverT())("aiSettings.errors.notLoaded"));
  }
}

export async function saveN8nAiConfigAction(input: {
  webhook_url?: string;
  secret_token?: string;
}): Promise<ActionResult<N8nAiPublicConfig>> {
  try {
    await requirePermissionAction("can_manage_settings", { module: "ai" });
    const checked = validateN8nWebhookUrl(input.webhook_url || "");
    if (!checked.ok) return { success: false, error: checked.error };

    const admin = await createSupabaseAdminClient();
    const existing = await admin
      .from("system_settings")
      .select("value")
      .eq("key", N8N_AI_CONFIG_KEY)
      .maybeSingle();
    if (existing.error) return { success: false, error: existing.error.message };

    const previous = parseN8nAiConfig(existing.data?.value);
    const nextSecret = (input.secret_token || "").trim();
    const config = parseN8nAiConfig({
      webhook_url: normalizeN8nWebhookUrl(checked.url),
      secret_token: nextSecret || previous.secret_token,
    });

    const { error } = await admin.from("system_settings").upsert(
      {
        key: N8N_AI_CONFIG_KEY,
        value: config,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "key" }
    );
    if (error) return { success: false, error: error.message };
    return { success: true, data: toPublicN8nConfig(config) };
  } catch (err) {
    return catchActionError(err, (await serverT())("aiSettings.errors.notSaved"));
  }
}
