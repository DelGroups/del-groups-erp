import { isPublicAuthPath } from "@/lib/auth/publicRoutes";

const BASE = "https://app.invalid";

/**
 * A `?next=` value as an in-app path. Anything that would leave the app ("//evil.example",
 * "https://…", "javascript:…") and the sign-in pages themselves become the fallback.
 */
export function safeNextPath(value: string | null | undefined, fallback = "/"): string {
  const raw = (value ?? "").trim();
  if (!raw.startsWith("/")) return fallback;

  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return fallback;
  }
  // The second check: "/.//evil.example" stays on BASE but its pathname is "//evil.example".
  if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback;
  if (isPublicAuthPath(url.pathname)) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
