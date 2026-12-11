/** The parts of a Supabase Auth error the screens need. */
export interface AuthErrorLike {
  name?: string;
  code?: string;
  status?: number;
  message?: string;
}

const KEY_BY_CODE: Record<string, string> = {
  invalid_credentials: "auth.invalidCredentials",
  email_not_confirmed: "auth.emailNotConfirmed",
  over_request_rate_limit: "auth.tooManyRequests",
  over_email_send_rate_limit: "auth.tooManyEmails",
  user_banned: "auth.accountInactive",
  same_password: "auth.samePassword",
  weak_password: "auth.weakPassword",
  session_not_found: "auth.sessionExpired",
  session_expired: "auth.sessionExpired",
  // ?error= codes the app itself sends to /login
  account_inactive: "auth.accountInactive",
  no_profile: "auth.noProfile",
  invalid_invite: "auth.invalidInviteCallback",
  link_expired: "auth.linkExpired",
};

/** i18n key for an auth error: Supabase's own text is English, so it is never shown. */
export function authErrorKey(error: AuthErrorLike): string {
  const byCode = error.code ? KEY_BY_CODE[error.code] : undefined;
  if (byCode) return byCode;

  if (error.name === "AuthSessionMissingError") return "auth.sessionExpired";
  if (error.status === 429) return "auth.tooManyRequests";
  if (
    error.name === "AuthRetryableFetchError" ||
    /failed to fetch|networkerror|load failed|fetch failed/i.test(error.message ?? "")
  ) {
    return "auth.networkError";
  }
  // Auth servers that send no code.
  if (error.message === "Invalid login credentials") return "auth.invalidCredentials";
  if (error.message === "Email not confirmed") return "auth.emailNotConfirmed";
  return "auth.unexpectedError";
}

/** i18n key for /login?error=…; null for anything unknown (the URL's text is never shown). */
export function loginErrorParamKey(param: string | null): string | null {
  return (param && KEY_BY_CODE[param]) || null;
}
