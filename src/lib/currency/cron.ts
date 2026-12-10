import { timingSafeEqual } from "node:crypto";

/** Constant-time check of "Authorization: Bearer <secret>" against CURRENCY_CRON_SECRET. A missing or short secret refuses everyone. */
export function currencyCronAuthorized(header: string | null, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const secret = (env.CURRENCY_CRON_SECRET ?? "").trim().replace(/^["']|["']$/g, "");
  if (secret.length < 16) return false;
  const match = /^Bearer\s+(.+)$/i.exec((header ?? "").trim());
  if (!match) return false;
  const given = Buffer.from(match[1].trim());
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
