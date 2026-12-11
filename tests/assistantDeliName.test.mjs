// DELI-2: with ASSISTANT_DELI the assistant is called Deli, in its prompts and on its screens; without it nothing changes.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assistantSystemPrompt } from "../src/lib/assistant/prompt.ts";
import { BRIEFING_SYSTEM_PROMPT, briefingSystemPrompt } from "../src/lib/assistant/insights/briefing.ts";
import { LEARN_SYSTEM_PROMPT, learnSystemPrompt } from "../src/lib/assistant/memory.ts";
import { DELI_NAMED_KEYS, deliNameKey } from "../src/lib/assistant/ui/deliName.ts";
import { AVATAR_STATES, avatarLabelKey } from "../src/lib/assistant/ui/avatar.ts";
import { azMessages as az } from "../src/i18n/messages/az.ts";
import { enMessages as en } from "../src/i18n/messages/en.ts";
import { ruMessages as ru } from "../src/i18n/messages/ru.ts";

const INPUT = { productName: "DEL ERP", company: "Del Groups", currency: "AZN", language: "az", userName: "Aysel", role: "Admin", isAdmin: true, skills: ["sales"] };
const sha = (text) => createHash("sha256").update(text).digest("hex");
const at = (messages, key) => key.split(".").reduce((o, k) => o?.[k], messages);

test("the chat prompt: Deli with the switch, the old text without it, both stable", () => {
  const off = assistantSystemPrompt(INPUT);
  const on = assistantSystemPrompt({ ...INPUT, deli: true });
  assert.equal(off, assistantSystemPrompt({ ...INPUT, deli: false }));
  assert.equal(on, assistantSystemPrompt({ ...INPUT, deli: true }));
  assert.equal(
    off.split("\n")[0],
    "You are Del Assistant, a colleague inside DEL ERP, the ERP of Del Groups (Azerbaijan, books in AZN, VAT 18%)."
  );
  // The whole text as it was before DELI-2, its changeable parts (skills, memory) left out.
  assert.equal(sha(off.slice(0, off.indexOf("Skills you have"))), "d015aa1a8247a0cf98626920bc0a56d8a6f380d256bedff67aeeed227961c54c");
  const lines = on.split("\n");
  assert.equal(lines[0], "You are Deli, the friendly assistant of DEL ERP, the ERP of Del Groups (Azerbaijan, books in AZN, VAT 18%).");
  assert.match(lines[1], /^Your name is Deli .*Дели.*never sarcastic.*brief and exact with numbers.*DEL ERP team\.$/);
  assert.deepEqual(lines.slice(2), off.split("\n").slice(1), "everything else is the same");
  assert.ok(!on.includes("Del Assistant"));
});

test("the morning briefing and the learning summary call it Deli too", () => {
  for (const [old, make] of [[BRIEFING_SYSTEM_PROMPT, briefingSystemPrompt], [LEARN_SYSTEM_PROMPT, learnSystemPrompt]]) {
    assert.equal(make(false), old);
    assert.ok(old.includes("Del Assistant"));
    assert.ok(!make(true).includes("Del Assistant") && make(true).includes("Deli"));
  }
});

test("the panel's texts: the key changes only with Deli, and only where the assistant is named", () => {
  assert.equal(deliNameKey("assistant.title", false), "assistant.title");
  assert.equal(deliNameKey("assistant.title", true), "assistant.deli.names.title");
  assert.equal(deliNameKey("assistant.memory.source_assistant", true), "assistant.deli.names.memory.source_assistant");
  assert.equal(deliNameKey("assistant.newChat", true), "assistant.newChat");
  for (const state of AVATAR_STATES) assert.ok(DELI_NAMED_KEYS.has(avatarLabelKey(state)), state);
});

test("every one of them exists in az, en and ru and says Deli", () => {
  for (const messages of [az, en, ru]) {
    for (const key of DELI_NAMED_KEYS) {
      assert.equal(typeof at(messages, key), "string", key);
      assert.match(at(messages, deliNameKey(key, true)), /Deli|Дели/, key);
    }
  }
  assert.equal(at(az, "assistant.deli.names.greetingNoName"), "Salam! Mən Deli. Necə kömək edim?");
  assert.equal(at(az, "assistant.title"), "Köməkçi", "without Deli: as before");
  for (const messages of [az, en, ru]) assert.match(at(messages, "assistant.deli.names.greeting"), /\{name\}/);
});
