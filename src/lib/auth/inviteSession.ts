import { supabase } from "@/lib/supabase";
import { hasAuthLink, openAuthLink, readAuthLink, type AuthLinkResult } from "@/lib/auth/authLink";

/** User id whose emailed link was accepted in this tab, until the password is saved. */
const ACCEPTED_KEY = "erp-auth-link-user";

let opening: { url: string; result: Promise<AuthLinkResult> } | null = null;

async function openOnce(url: string): Promise<AuthLinkResult> {
  const params = readAuthLink(url);

  if (!hasAuthLink(params)) {
    // Page reloaded after its link was accepted: carry on with that same user's session.
    // Anyone else's session (e.g. the admin's who sent the invite) is never used.
    const accepted = sessionStorage.getItem(ACCEPTED_KEY);
    if (accepted) {
      const { data } = await supabase.auth.getSession();
      if (data.session?.user.id === accepted) return { session: data.session, problem: null };
    }
    return { session: null, problem: "missing" };
  }

  const result = await openAuthLink(supabase, params);
  if (result.session) {
    sessionStorage.setItem(ACCEPTED_KEY, result.session.user.id);
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }
  return result;
}

/**
 * Opens the invite/recovery link in the current URL. A link works once, so a second call
 * for the same URL (React running an effect twice) shares the first one's result.
 */
export function openLinkFromUrl(): Promise<AuthLinkResult> {
  const url = window.location.href;
  if (opening?.url !== url) opening = { url, result: openOnce(url) };
  return opening.result;
}

/** The password is saved: the accepted link is finished with. */
export function finishAuthLink(): void {
  sessionStorage.removeItem(ACCEPTED_KEY);
  opening = null;
}
