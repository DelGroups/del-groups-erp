import { dateFormat } from "./localeDate";

/**
 * "Today" of the company: the calendar day in Baku, whatever the time zone of the browser or the
 * server (the database's document_today()). `new Date().toISOString().slice(0, 10)` is the UTC day,
 * which is yesterday between 00:00 and 04:00 in Baku; tests/companyToday.test.mjs bans it.
 */
export const COMPANY_TIME_ZONE = "Asia/Baku";

/** yyyy-mm-dd in Baku, `addDays` days from `now`. */
export function companyToday(now: Date = new Date(), addDays = 0): string {
  // en-CA formats as yyyy-mm-dd. Baku has no summer time, so a day is always 24 hours.
  return dateFormat("en-CA", { timeZone: COMPANY_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now.getTime() + addDays * 86_400_000));
}

/** yyyy-mm of the current month in Baku. */
export function companyMonth(now: Date = new Date()): string {
  return companyToday(now).slice(0, 7);
}

/** yyyy-mm-ddThh:mm in Baku, the value of a date-and-time field. */
export function companyDateTime(now: Date = new Date()): string {
  const time = dateFormat("en-GB", { timeZone: COMPANY_TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  return `${companyToday(now)}T${time}`;
}

/** The moment a date-and-time field's Baku value means, for a timestamp column. */
export function companyDateTimeToIso(value: string): string {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00+04:00` : value;
}
