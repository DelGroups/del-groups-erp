/**
 * DELI-2: with ASSISTANT_DELI on, the texts that name the assistant come from `assistant.deli.names.*`
 * ("Deli") instead of `assistant.*` ("Köməkçi").
 */
export const DELI_NAMED_KEYS: ReadonlySet<string> = new Set(
  [
    "title",
    "open",
    "close",
    "greeting",
    "greetingNoName",
    "inputLabel",
    "historyEmptyBody",
    "avatar.idle",
    "avatar.listening",
    "avatar.thinking",
    "avatar.speaking",
    "avatar.attention",
    "avatar.alert",
    "avatar.success",
    "avatar.sleeping",
    "memory.source_assistant",
    "memory.evidenceConversation",
  ].map((key) => `assistant.${key}`)
);

/** The i18n key to show for a key: its Deli text when the assistant is Deli and the text names it. */
export function deliNameKey(key: string, deli: boolean): string {
  return deli && DELI_NAMED_KEYS.has(key) ? key.replace("assistant.", "assistant.deli.names.") : key;
}
