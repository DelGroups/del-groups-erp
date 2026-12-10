import type { PermissionKey, UserProfile } from "@/types/database.types";
import type { User } from "@supabase/supabase-js";
import { getServerAuthContext } from "@/lib/supabaseServer";
import { userHasPermission } from "@/lib/auth/routePermissions";
import { assertModulesEnabled } from "@/lib/modules/server";
import { moduleForPermission } from "@/modules/enabled";
import type { ModuleId } from "@/modules/types";
import { serverT } from "@/i18n/server";
import { azMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";
import { ACTION_AUTH_MESSAGE_KEYS, type ActionAuthCode } from "@/lib/auth/actionAuthCodes";

export type { ActionAuthCode } from "@/lib/auth/actionAuthCodes";

export class ActionAuthError extends Error {
  /** Set for the shared auth checks; the message is then the code's text in the user's language. */
  readonly code?: ActionAuthCode;

  constructor(message: string, code?: ActionAuthCode) {
    super(message);
    this.name = "ActionAuthError";
    this.code = code;
  }
}

/** The shared auth error for `code`, with its text in the request user's language (I18N-2). */
export async function actionAuthError(code: ActionAuthCode): Promise<ActionAuthError> {
  const t = await serverT();
  return new ActionAuthError(t(ACTION_AUTH_MESSAGE_KEYS[code]), code);
}

export type ActionAuthContext = {
  user: User;
  profile: UserProfile | null;
};

/**
 * Signed-in, active user with `permission`, in a module the tenant has: the
 * module that owns the permission and, if given, `options.module` (for actions
 * of a module that reuses another module's permission, e.g. CRM settings).
 */
export async function requirePermissionAction(
  permission: PermissionKey,
  options?: { module?: ModuleId }
): Promise<ActionAuthContext> {
  const { user, profile } = await getServerAuthContext();

  if (!user) {
    throw await actionAuthError("auth_required");
  }

  if (profile?.is_active === false) {
    throw await actionAuthError("account_inactive");
  }

  const allowed = userHasPermission(profile, permission);

  if (!allowed) {
    throw await actionAuthError("forbidden");
  }

  await assertModulesEnabled(moduleForPermission(permission), options?.module);

  return { user, profile };
}

/** RPC error codes and the i18n key of their text; the az texts are the old literals. */
const RPC_ERROR_KEYS: ReadonlyArray<[codes: string[], key: string]> = [
  [["foreign_account_blocked"], "rpcErrors.foreignAccountBlocked"],
  [["account_currency_locked"], "rpcErrors.accountCurrencyLocked"],
  [["fc_rate_required"], "rpcErrors.fcRateRequired"],
  [["fc_amount_mismatch"], "rpcErrors.fcAmountMismatch"],
  [["fc_same_currency"], "rpcErrors.fcSameCurrency"],
  [["forbidden"], "auth.actionErrors.forbidden"],
  [["insufficient_balance"], "rpcErrors.insufficientBalance"],
  [["account_not_found"], "vatSettlement.errors.vat_account_not_found"],
  [["employee_not_found"], "hr.errors.employeeNotFound"],
  [["invalid_commission_ids"], "rpcErrors.invalidCommissionIds"],
  [["net_amount_zero"], "rpcErrors.netAmountZero"],
  [["invalid_amount"], "payments.amountRequired"],
  [["invalid_quality_score", "invalid_delivery_score"], "purchases.ratingErrors.scoreRange"],
];

const azT = (key: string) => translate(azMessages, key);

/**
 * Maps an RPC error code to its text. Pass `await serverT()` from a server action for the user's
 * language; without `t` the text is Azerbaijani (sync helpers keep the old behaviour).
 */
export function mapRpcError(message: string, t: (key: string) => string = azT): string {
  for (const [codes, key] of RPC_ERROR_KEYS) {
    if (codes.some((code) => message.includes(code))) return t(key);
  }
  return message;
}
