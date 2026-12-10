// The labels of the expense views are shown as they are: one with a {placeholder} would show it as raw text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { expensesDefinition } from "../src/modules/expenses/views/expenses.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const labelKeys = (node) =>
  node && typeof node === "object" && typeof node !== "function"
    ? Object.entries(node).flatMap(([k, v]) => (k === "labelKey" ? [v] : labelKeys(v)))
    : [];

for (const [name, messages] of Object.entries({ az: azMessages, en: enMessages, ru: ruMessages })) {
  test(`expense labels are complete texts (${name})`, () => {
    const keys = [...new Set(labelKeys(expensesDefinition({ fetchAll: async () => [] }, true)))];
    assert.ok(keys.includes("expenses.engine.paidByEmployee"));
    for (const key of keys) {
      const text = key.split(".").reduce((at, part) => at?.[part], messages);
      assert.equal(typeof text, "string", key);
      assert.doesNotMatch(text, /[{}]/, key);
    }
  });
}
