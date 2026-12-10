// SEARCH-1: global search in the command palette. The flag, the folding that mirrors public.search_key,
// when a query is sent, where hits open (and that each screen exists), parsing and grouping, and the
// migration's promises. The database behaviour is checked by supabase/tests/global_search.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  GLOBAL_SEARCH_DOC_KINDS,
  GLOBAL_SEARCH_KINDS,
  globalSearchHref,
  globalSearchTerm,
  groupGlobalSearchHits,
  parseGlobalSearchHits,
  searchKey,
} from "../src/lib/search/globalSearch.ts";
import { isGlobalSearchDocsEnabled, isGlobalSearchEnabled } from "../src/lib/features/globalSearch.ts";

const MIGRATION = "supabase/migrations/20261221100000_global_search.sql";
const DOCS_MIGRATION = "supabase/migrations/20270101100000_global_search_docs.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("GLOBAL_SEARCH is off unless exactly true", () => {
  assert.equal(isGlobalSearchEnabled({}), false);
  assert.equal(isGlobalSearchEnabled({ GLOBAL_SEARCH: "1" }), false);
  assert.equal(isGlobalSearchEnabled({ GLOBAL_SEARCH: " True " }), true);
});

test("searchKey folds case, Azerbaijani letters and punctuation like public.search_key", () => {
  assert.equal(searchKey("SS-2026-00039"), "ss202600039");
  assert.equal(searchKey("Şirkət İlkin Ölçü Ğ Ç Ü ı"), "sirketilkinolcugcui");
  assert.equal(searchKey("+994 (50) 123-45-67"), "994501234567");
  assert.equal(searchKey("Склад №1"), "склад1");
  assert.equal(searchKey(null), "");
});

test("a query is sent from 2 letters or digits", () => {
  assert.equal(globalSearchTerm("s"), null);
  assert.equal(globalSearchTerm(" - "), null);
  assert.equal(globalSearchTerm("  00039 "), "00039");
  assert.equal(globalSearchTerm("ə1"), "ə1");
  assert.equal(globalSearchTerm("x".repeat(200)).length, 80);
});

test("every kind opens an existing screen", () => {
  const screens = {
    sale: ["/sales/abc", "src/app/sales/[id]/page.tsx"],
    purchase: ["/purchases?record=abc", "src/app/purchases/page.tsx"],
    import: ["/imports/abc", "src/app/imports/[id]/page.tsx"],
    inventory_count: ["/inventory/counts/abc", "src/app/inventory/counts/[id]/page.tsx"],
    stock_transfer: ["/inventory/transfers/abc", "src/app/inventory/transfers/[id]/page.tsx"],
    cash_transfer: ["/cash-bank/transfers/abc", "src/app/cash-bank/transfers/[id]/page.tsx"],
    quotation: ["/crm", "src/app/crm/page.tsx"],
    contract: ["/contracts?record=abc", "src/app/contracts/page.tsx"],
    expense: ["/expenses?record=abc", "src/app/expenses/page.tsx"],
    payment: ["/dashboard/payments?record=abc", "src/app/dashboard/payments/page.tsx"],
    journal_entry: ["/dashboard/reports/financial", "src/app/dashboard/reports/financial/page.tsx"],
    partner: ["/dashboard/partners/abc", "src/app/dashboard/partners/[id]/page.tsx"],
    product: ["/products?highlight=abc", "src/app/products/page.tsx"],
  };
  assert.deepEqual(Object.keys(screens).sort(), [...GLOBAL_SEARCH_KINDS].sort());
  for (const kind of GLOBAL_SEARCH_KINDS) {
    const [href, file] = screens[kind];
    assert.equal(globalSearchHref({ kind, id: "abc" }), href, kind);
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  }
  assert.equal(globalSearchHref({ kind: "sale", id: "a/b" }), "/sales/a%2Fb");
});

test("hits are parsed, unknown kinds dropped, and grouped in a fixed order", () => {
  const hits = parseGlobalSearchHits([
    { kind: "product", id: "p1", title: "Laminat", subtitle: "GSQ-77", date: null, status: null },
    { kind: "sale", id: "s1", title: "SS-2026-00039", subtitle: "Competo", date: "2026-11-20T00:00:00", status: "draft" },
    { kind: "journal", id: "j1", title: "JE-1" },
    { kind: "sale", id: "s2", title: "SS-2025-00039", subtitle: null, date: "2026-11-21", status: "posted" },
    { kind: "partner", id: 7, title: "bad id" },
    null,
  ]);
  assert.equal(hits.length, 3);
  assert.equal(hits[1].date, "2026-11-20");
  assert.deepEqual(
    groupGlobalSearchHits(hits).map((g) => [g.kind, g.hits.map((h) => h.id)]),
    [["sale", ["s1", "s2"]], ["product", ["p1"]]]
  );
  assert.deepEqual(parseGlobalSearchHits({ not: "an array" }), []);
});

test("migration: invoker rights, signed-in users only, folding matches the client", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /FUNCTION public\.global_search\(p_query text, p_limit integer DEFAULT 5\)[\s\S]*?SECURITY INVOKER/);
  assert.ok(!/SECURITY DEFINER/.test(sql));
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.global_search\(text, integer\) FROM PUBLIC, anon;/);
  assert.match(sql, /translate\(coalesce\(p_text, ''\), 'ƏəİIıÖöÜüĞğŞşÇç', 'eeiiioouuggsscc'\)/);
  const docs = read(DOCS_MIGRATION);
  assert.match(docs, /SECURITY INVOKER\nSET search_path/);
  assert.ok(!/SECURITY DEFINER/.test(docs));
  assert.match(docs, /REVOKE ALL ON FUNCTION public\.global_search\(text, integer\) FROM PUBLIC, anon;/);
  for (const kind of GLOBAL_SEARCH_KINDS) {
    assert.ok(docs.includes(`'kind', '${kind}'`), kind);
    assert.equal(sql.includes(`'kind', '${kind}'`), !GLOBAL_SEARCH_DOC_KINDS.includes(kind), kind);
  }
  assert.ok(read(".github/workflows/db-baseline.yml").includes("supabase/tests/global_search_docs.sql"));
  assert.ok(read(".github/workflows/db-baseline.yml").includes("supabase/tests/global_search.sql"));
});

test("both palettes use the search", () => {
  assert.match(read("src/components/shell/NewShell.tsx"), /useGlobalSearchPaletteGroups\(paletteQuery, navigateTo\)/);
  assert.match(read("src/components/layout/CommandPalette.tsx"), /useGlobalSearch\(open \? query : ""\)/);
});

test("GLOBAL_SEARCH_DOCS turns the search and its extra kinds on; GLOBAL_SEARCH alone does not", () => {
  assert.equal(isGlobalSearchDocsEnabled({ GLOBAL_SEARCH: "true" }), false);
  assert.equal(isGlobalSearchDocsEnabled({ GLOBAL_SEARCH_DOCS: "1" }), false);
  assert.equal(isGlobalSearchDocsEnabled({ GLOBAL_SEARCH_DOCS: "true" }), true);
  assert.equal(isGlobalSearchEnabled({ GLOBAL_SEARCH_DOCS: "true" }), true);
  assert.match(read("src/components/search/GlobalSearch.tsx"), /docs \? found\.hits : found\.hits\.filter\(\(h\) => !GLOBAL_SEARCH_DOC_KINDS\.includes\(h\.kind\)\)/);
});

test("a quotation opens its deal, a journal entry the document it was posted for", () => {
  const [quote, entry, manual] = parseGlobalSearchHits([
    { kind: "quotation", id: "q1", title: "Q-1", open_id: "d1" },
    { kind: "journal_entry", id: "j1", title: "JE-1", open_kind: "expense", open_id: "e1" },
    { kind: "journal_entry", id: "j2", title: "JE-2", open_kind: "journal_entry", open_id: "j2" },
  ]);
  assert.equal(globalSearchHref(quote), "/crm/d1");
  assert.equal(globalSearchHref(entry), "/expenses?record=e1");
  assert.equal(globalSearchHref(manual), "/dashboard/reports/financial");
});
