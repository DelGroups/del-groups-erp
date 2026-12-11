import type { EmailOtpType, Session, SupabaseClient } from "@supabase/supabase-js";
import { authErrorKey, type AuthErrorLike } from "@/lib/auth/authErrors";

/** Why an emailed link did not sign the person in. */
export type AuthLinkProblem =
  /** No token in the URL (page opened directly). */
  | "missing"
  /** Expired, already used, or replaced by a newer email. */
  | "expired"
  /** Asked for in one browser, opened in another (the PKCE verifier lives in the first). */
  | "other_browser"
  /** Supabase could not be reached; the link may still be good. */
  | "network"
  | "invalid";

export interface AuthLinkParams {
  code: string | null;
  tokenHash: string | null;
  type: EmailOtpType | null;
  accessToken: string | null;
  refreshToken: string | null;
  /** Supabase sent the person back with an error instead of a token. */
  errorCode: string | null;
}

export type AuthLinkResult =
  | { session: Session; problem: null }
  | { session: null; problem: AuthLinkProblem };

type AuthClient = { auth: Pick<SupabaseClient["auth"], "exchangeCodeForSession" | "verifyOtp" | "setSession"> };

/** Reads the parameters of an invite/recovery link (query and hash). */
export function readAuthLink(url: string): AuthLinkParams {
  const parsed = new URL(url);
  const search = parsed.searchParams;
  const hash = new URLSearchParams(parsed.hash.replace(/^#/, ""));
  const either = (key: string) => search.get(key) ?? hash.get(key);

  return {
    code: search.get("code"),
    tokenHash: search.get("token_hash"),
    type: either("type") as EmailOtpType | null,
    accessToken: hash.get("access_token"),
    refreshToken: hash.get("refresh_token"),
    errorCode: either("error_code") ?? either("error"),
  };
}

/** True when the URL carries anything an emailed link leaves behind (a token or an error). */
export function hasAuthLink(params: AuthLinkParams): boolean {
  return Boolean(
    params.code || params.tokenHash || (params.accessToken && params.refreshToken) || params.errorCode
  );
}

const EXPIRED_CODES = new Set([
  "otp_expired",
  "access_denied",
  "flow_state_expired",
  "flow_state_not_found",
  // The verifier of a newer email does not fit the code of an older one.
  "bad_code_verifier",
]);

function problemFrom(error: AuthErrorLike): AuthLinkProblem {
  if (error.code === "pkce_code_verifier_not_found" || error.name === "AuthPKCECodeVerifierMissingError") {
    return "other_browser";
  }
  if (error.code && EXPIRED_CODES.has(error.code)) return "expired";
  if (authErrorKey(error) === "auth.networkError") return "network";
  return "invalid";
}

/**
 * Signs in with the one-time token of an emailed link. The new session replaces whatever
 * session the browser had; nothing is signed out first. signOut() also deletes the PKCE
 * verifier, so calling it before the exchange makes every ?code= link fail.
 */
export async function openAuthLink(client: AuthClient, params: AuthLinkParams): Promise<AuthLinkResult> {
  let outcome: { data: { session: Session | null }; error: AuthErrorLike | null };

  try {
    if (params.code) {
      outcome = await client.auth.exchangeCodeForSession(params.code);
    } else if (params.tokenHash && params.type) {
      outcome = await client.auth.verifyOtp({ token_hash: params.tokenHash, type: params.type });
    } else if (params.accessToken && params.refreshToken) {
      outcome = await client.auth.setSession({
        access_token: params.accessToken,
        refresh_token: params.refreshToken,
      });
    } else if (params.errorCode) {
      return { session: null, problem: problemFrom({ code: params.errorCode }) };
    } else {
      return { session: null, problem: params.tokenHash ? "invalid" : "missing" };
    }
  } catch (error) {
    outcome = { data: { session: null }, error: error as AuthErrorLike };
  }

  if (outcome.error) {
    console.error("[auth] emailed link failed:", outcome.error.code ?? outcome.error.message);
    return { session: null, problem: problemFrom(outcome.error) };
  }
  if (!outcome.data.session) return { session: null, problem: "invalid" };
  return { session: outcome.data.session, problem: null };
}
