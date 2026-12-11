// The emails Supabase Auth sends (docs/email-templates) and the language they are written in.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { renderGoTemplate } from "../scripts/goTemplate.mjs";

const url = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(url(path), "utf8");

const EMAILS = {
  "reset-password": {
    type: "recovery",
    az: ["Şifrənin bərpası", "Yeni şifrə təyin et", "Del ERP: şifrənin bərpası"],
    en: ["Reset your password", "Set new password", "Del ERP: reset your password"],
    ru: ["Восстановление пароля", "Задать новый пароль", "Del ERP: восстановление пароля"],
  },
  "invite-user": {
    type: "invite",
    az: ["Del ERP-yə dəvət olundunuz", "Dəvəti qəbul et", "Del ERP: dəvət"],
    en: ["You&#39;re invited to Del ERP", "Accept invitation", "Del ERP: invitation"],
    ru: ["Вас пригласили в Del ERP", "Принять приглашение", "Del ERP: приглашение"],
  },
};

for (const [name, email] of Object.entries(EMAILS)) {
  const body = read(`docs/email-templates/${name}.html`);
  const subject = read(`docs/email-templates/${name}.subject.txt`);
  const data = (locale) => ({
    Data: locale === undefined ? {} : { locale },
    RedirectTo: "https://erp.example.com/page",
    TokenHash: "abc",
  });

  test(`${name}: each language has its own texts and subject, and no others`, () => {
    for (const locale of ["az", "en", "ru"]) {
      const html = renderGoTemplate(body, data(locale));
      const [title, button, subjectText] = email[locale];
      assert.ok(html.startsWith("<!DOCTYPE html>"));
      assert.match(html, new RegExp(`<html lang="${locale}">`));
      assert.ok(html.includes(title) && html.includes(button), locale);
      assert.equal(renderGoTemplate(subject, data(locale), { html: false }).trim(), subjectText);
      for (const other of ["az", "en", "ru"].filter((l) => l !== locale)) assert.ok(!html.includes(email[other][1]));
      assert.ok(!html.includes("{{"));
    }
  });

  test(`${name}: Azerbaijani when the language is missing or unknown`, () => {
    for (const locale of [undefined, null, "", "de"]) {
      const html = renderGoTemplate(body, data(locale));
      assert.ok(html.includes(email.az[0]) && html.includes('<html lang="az">'), String(locale));
      assert.equal(renderGoTemplate(subject, data(locale), { html: false }).trim(), email.az[2]);
    }
  });

  test(`${name}: the button and the plain link open the one-time link; the logo is in the repo`, () => {
    const html = renderGoTemplate(body, data("en"));
    const link = `https://erp.example.com/page?token_hash=abc&type=${email.type}`;
    assert.equal(html.split(`href="${link}"`).length - 1, 2);
    assert.ok(html.includes(`>${link}</a>`));
    assert.doesNotMatch(body, /ConfirmationURL/);
    assert.match(html, /src="https:\/\/erp\.del-groups\.com\/email\/logo\.png"/);
    assert.ok(existsSync(url("public/email/logo.png")));
  });
}

test("the account keeps the user's language, and an invite is in the inviting user's language", () => {
  const provider = read("src/i18n/I18nProvider.tsx");
  assert.match(provider, /updateUser\(\{ data: \{ locale: next \} \}\)/);
  assert.match(provider, /user_metadata\?\.locale/);
  // profiles has no locale column, so profile.locale is always "az": using it would reset the language.
  assert.doesNotMatch(provider, /profile\?\.locale/);
  assert.match(read("src/app/api/users/invite/route.ts"), /locale: await serverLocale\(\)/);
});
