/**
 * Error codes of the shared auth checks (requirePermissionAction, requirePermissionApi and the
 * per-module copies). The thrown message is the i18n text of the code in the request user's language
 * (az unchanged: "Giriş tələb olunur", "İcazəniz yoxdur", ...); src/lib/forms/rpcErrors.ts maps the code
 * or any language's text. Client-safe: no next/headers here.
 */
export type ActionAuthCode = "auth_required" | "account_inactive" | "forbidden";

export const ACTION_AUTH_MESSAGE_KEYS: Record<ActionAuthCode, string> = {
  auth_required: "auth.actionErrors.authRequired",
  account_inactive: "auth.accountInactive",
  forbidden: "auth.actionErrors.forbidden",
};
