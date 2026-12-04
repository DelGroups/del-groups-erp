import { azMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";

/** t() as the production helpers take it: the user's translator from useI18n() or serverT(). */
export type ProductionT = (key: string, params?: Record<string, string | number>) => string;

/** Azerbaijani: the default when a shared helper is called without the user's translator. */
export const azProductionT: ProductionT = (key, params) => translate(azMessages, key, params);
