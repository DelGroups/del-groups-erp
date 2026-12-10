/**
 * UI_UNIFIED: a placeholder without its "-- … --" dashes ("-- Müştərini seçin --" → "Müştərini seçin").
 * The old texts stay for the screens that still show them.
 */
export function plainPlaceholder(text: string): string {
  return text.replace(/^\s*(?:-{2,}|—)\s*/, "").replace(/\s*(?:-{2,}|—)\s*$/, "");
}
