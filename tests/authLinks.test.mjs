// Emailed links (forgot password, invite), sign-in error texts and the ?next= path.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { hasAuthLink, openAuthLink, readAuthLink } from "../src/lib/auth/authLink.ts";
import { authErrorKey, loginErrorParamKey } from "../src/lib/auth/authErrors.ts";
import { safeNextPath } from "../src/lib/auth/safeNextPath.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const PAGE = "https://erp.example.com/update-password";

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u1", exp: 4102444800 })}.c2ln`;
const USER = { id: "u1", aud: "authenticated", email: "x@example.com", app_metadata: {}, user_metadata: {}, created_at: "" };

/** A real Supabase client set up like the browser's, against a fake auth server. */
function realClient(answer = () => null) {
  const store = new Map();
  const calls = [];
  const client = createClient("https://ref.supabase.co", "sb_publishable_test", {
    auth: {
      flowType: "pkce",
      detectSessionInUrl: false,
      autoRefreshToken: false,
      storage: {
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => void store.set(key, value),
        removeItem: (key) => void store.delete(key),
      },
    },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        calls.push({ path: `${url.pathname}${url.search}`, body: init?.body ? JSON.parse(init.body) : null });
        const custom = answer(url);
        if (custom) return Response.json(custom.body, { status: custom.status });
        if (url.pathname.endsWith("/recover")) return Response.json({});
        if (url.pathname.endsWith("/user")) return Response.json(USER);
        return Response.json({
          access_token: jwt, refresh_token: "r1", token_type: "bearer", expires_in: 3600, expires_at: 4102444800, user: USER,
        });
      },
    },
  });
  return { client, calls };
}

const open = (client, url) => openAuthLink(client, readAuthLink(url));

test("forgot password: the link's code signs in, using the verifier saved when it was asked for", async () => {
  const { client, calls } = realClient();
  await client.auth.resetPasswordForEmail("x@example.com", { redirectTo: PAGE });
  const result = await open(client, `${PAGE}?code=abc`);

  assert.equal(result.problem, null);
  assert.equal(result.session.user.id, "u1");
  const exchange = calls.find((call) => call.path.includes("grant_type=pkce"));
  assert.equal(exchange.body.auth_code, "abc");
  assert.ok(exchange.body.code_verifier);
  assert.ok(!calls.some((call) => call.path.includes("/logout")));
});

test("the bug: signing out first deletes the verifier, so the same link cannot work", async () => {
  const { client } = realClient();
  await client.auth.resetPasswordForEmail("x@example.com", { redirectTo: PAGE });
  await client.auth.signOut({ scope: "local" });
  assert.deepEqual(await open(client, `${PAGE}?code=abc`), { session: null, problem: "other_browser" });
});

test("a link opened in another browser says so, without calling the server", async () => {
  const { client, calls } = realClient();
  assert.deepEqual(await open(client, `${PAGE}?code=abc`), { session: null, problem: "other_browser" });
  assert.equal(calls.length, 0);
});

test("a token_hash link works in any browser", async () => {
  const { client, calls } = realClient();
  const result = await open(client, `${PAGE}?token_hash=th&type=recovery`);
  assert.equal(result.session.user.id, "u1");
  assert.equal(calls[0].path, "/auth/v1/verify");
  assert.deepEqual([calls[0].body.token_hash, calls[0].body.type], ["th", "recovery"]);
});

test("an invite link's hash tokens sign in", async () => {
  const { client } = realClient();
  const result = await open(client, `https://erp.example.com/auth/set-password#access_token=${jwt}&refresh_token=r1&type=invite`);
  assert.equal(result.session.user.id, "u1");
});

test("expired and used links are told apart from broken ones and from no connection", async () => {
  const none = realClient().client;
  assert.equal((await open(none, `${PAGE}?error=access_denied&error_code=otp_expired`)).problem, "expired");
  assert.equal((await open(none, `${PAGE}#error=access_denied&error_code=otp_expired&error_description=x`)).problem, "expired");
  assert.equal((await open(none, `${PAGE}#error=server_error&error_code=unexpected_failure`)).problem, "invalid");
  assert.equal((await open(none, PAGE)).problem, "missing");
  assert.equal((await open(none, `${PAGE}?token_hash=th`)).problem, "invalid");

  const expired = realClient(() => ({ status: 403, body: { error_code: "otp_expired", code: 403, msg: "expired" } })).client;
  assert.equal((await open(expired, `${PAGE}?token_hash=th&type=recovery`)).problem, "expired");

  const fake = (error) => ({ auth: { exchangeCodeForSession: async () => ({ data: { session: null }, error }) } });
  assert.equal((await open(fake({ code: "flow_state_not_found" }), `${PAGE}?code=a`)).problem, "expired");
  assert.equal((await open(fake({ code: "bad_code_verifier" }), `${PAGE}?code=a`)).problem, "expired");
  assert.equal((await open(fake({ name: "AuthRetryableFetchError", status: 0 }), `${PAGE}?code=a`)).problem, "network");
  const throwing = { auth: { exchangeCodeForSession: async () => { throw new TypeError("Failed to fetch"); } } };
  assert.equal((await open(throwing, `${PAGE}?code=a`)).problem, "network");
});

test("an ordinary URL carries no link", () => {
  assert.equal(hasAuthLink(readAuthLink("https://erp.example.com/login?next=/sales#top")), false);
});

test("the browser client never spends a link's code by itself, and the link code never signs out", () => {
  const client = read("src/lib/supabase.ts");
  assert.match(client, /detectSessionInUrl: false/);
  assert.equal(
    client.match(/createBrowserClient<Database>\(/g).length,
    client.match(/BROWSER_CLIENT_OPTIONS\)/g).length
  );
  assert.doesNotMatch(read("src/lib/auth/inviteSession.ts"), /signOut/);
  assert.doesNotMatch(read("src/lib/auth/authLink.ts"), /\.signOut\(/);
});

test("?next= stays inside the app", () => {
  assert.equal(safeNextPath("/sales?id=5&x=a#l"), "/sales?id=5&x=a#l");
  for (const bad of [null, "", "sales", "//evil.example", "/\\evil.example", "/.//evil.example", "https://evil.example", "javascript:alert(1)", "/login", "/login?next=/x", "/update-password"]) {
    assert.equal(safeNextPath(bad), "/", String(bad));
  }
});

test("auth errors become translated texts; text from the URL is never shown", async () => {
  assert.equal(authErrorKey({ code: "invalid_credentials" }), "auth.invalidCredentials");
  assert.equal(authErrorKey({ code: "over_email_send_rate_limit", status: 429 }), "auth.tooManyEmails");
  assert.equal(authErrorKey({ status: 429 }), "auth.tooManyRequests");
  assert.equal(authErrorKey({ message: "Failed to fetch" }), "auth.networkError");
  assert.equal(authErrorKey({ message: "Something new" }), "auth.unexpectedError");
  assert.equal(loginErrorParamKey("no_profile"), "auth.noProfile");
  assert.equal(loginErrorParamKey("Call +1 555 0100"), null);

  const sources = ["src/lib/auth/authErrors.ts", "src/app/update-password/page.client.tsx", "src/app/auth/set-password/page.client.tsx"];
  const keys = new Set(sources.flatMap((file) => [...read(file).matchAll(/"auth\.(\w+)"/g)].map((m) => m[1])));
  for (const locale of ["az", "en", "ru"]) {
    const messages = read(`src/i18n/messages/${locale}.ts`);
    const block = messages.slice(messages.search(/\n {2}auth: \{/), messages.search(/\n {2}permission: \{/));
    for (const key of keys) assert.match(block, new RegExp(`\\n {4}${key}:`), `${locale} auth.${key}`);
  }
});

test("proxy: a forgot-password code goes to the password page; renewed cookies reach the browser", () => {
  const proxy = read("src/proxy.ts");
  assert.match(proxy, /params\.get\("type"\) === "recovery" \|\| params\.has\("code"\)/);
  assert.match(proxy, /session\.applyTo\(forward\.next\(\)\)/);
  assert.match(proxy, /"next", `\$\{pathname\}\$\{search\}`/);
});
