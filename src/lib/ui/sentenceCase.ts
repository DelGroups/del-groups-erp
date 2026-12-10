/** Words that keep their capital in the middle of a text: product and key names. */
const KEEP = new Set(["Excel", "Enter", "Label"]);

/** "Yeni Anbar Əlavə Et" → "Yeni anbar əlavə et". Abbreviations (ƏDV, CSV, AZN) and the first word stay. */
export function sentenceCase(text: string, locale: string): string {
  const lower = (c: string) => (/^az/i.test(locale) ? (c === "İ" ? "i" : c === "I" ? "ı" : c.toLowerCase()) : c.toLowerCase());
  return text.replace(/(\s\(?)(\p{Lu})(\p{Ll}+)(?![\p{L}\d])/gu, (whole, before: string, first: string, rest: string) => (KEEP.has(first + rest) ? whole : before + lower(first) + rest));
}
