// Excel files (the "xlsx" package, SheetJS): the maintained build is installed, imported .xlsx / .xls / .csv
// files give the same rows, and the Excel files the app writes can be read back.   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { parseCsvRows, readSpreadsheetRows } from "../src/lib/csv/csvUtils.ts";
import { buildPolywoodImportTemplateCsv, parsePolywoodImportRows } from "../src/modules/polywood/lib/import.ts";
import { writeXlsxBytes } from "../src/lib/export/exportXlsx.ts";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");
const json = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));

function fileOf(sheet, bookType, name) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Import");
  return new File([new Uint8Array(XLSX.write(book, { type: "array", bookType }))], name);
}

test("SheetJS comes from its own site: the npm registry copy stopped at 0.18.5, with known vulnerabilities", () => {
  const url = "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz";
  assert.equal(json("package.json").dependencies.xlsx, url);
  const locked = json("package-lock.json").packages["node_modules/xlsx"];
  assert.equal(locked.resolved, url);
  assert.match(locked.integrity, /^sha512-/);
  assert.equal(XLSX.version, "0.20.3");
});

const ROWS = [
  ["Kod", "Ad", "Qiymət"],
  ["0012", "Şüşə Ə ğ & <b>", 12.5],
  ["869000000001", "", -3],
];
const READ = [
  ["Kod", "Ad", "Qiymət"],
  ["0012", "Şüşə Ə ğ & <b>", "12.5"],
  ["869000000001", "", "-3"],
];

test("import: .xlsx and .xls files give text rows, as shown in Excel", async () => {
  for (const [bookType, name] of [["xlsx", "a.xlsx"], ["xlsx", "A.XLSX"], ["biff8", "a.xls"]]) {
    const sheet = XLSX.utils.aoa_to_sheet(ROWS);
    sheet.D1 = { t: "n", v: 46000, z: "m/d/yy" };
    sheet.D2 = { t: "n", v: 86900000011 };
    sheet.D3 = { t: "s", v: "  boşluq  " };
    sheet["!ref"] = "A1:D3";
    const rows = await readSpreadsheetRows(fileOf(sheet, bookType, name));
    assert.deepEqual(rows.map((r) => r.slice(0, 3)), READ, name);
    assert.deepEqual(rows.map((r) => r[3]), ["12/9/25", "86900000011", "boşluq"], name);
  }
});

test("import: .csv files, and other files refused", async () => {
  assert.deepEqual(await readSpreadsheetRows(new File(["Kod,Ad\n0012,\"a, b\"\n"], "a.csv")), [["Kod", "Ad"], ["0012", "a, b"]]);
  await assert.rejects(readSpreadsheetRows(new File(["x"], "a.pdf")), /Unsupported file type/);
});

test("import: the Polywood template reads the same from Excel and from CSV", async () => {
  const csv = parseCsvRows(buildPolywoodImportTemplateCsv());
  const expected = parsePolywoodImportRows(csv);
  assert.equal(expected.length, 2);
  for (const [bookType, name] of [["xlsx", "t.xlsx"], ["biff8", "t.xls"]]) {
    const rows = await readSpreadsheetRows(fileOf(XLSX.utils.aoa_to_sheet(csv), bookType, name));
    assert.deepEqual(parsePolywoodImportRows(rows), expected, name);
  }
});

test("export: a list's Excel file keeps its text, amounts and dates, and can be imported back", async () => {
  const bytes = writeXlsxBytes(XLSX, {
    sheetName: "Satış",
    rows: [{ a: "Şüşə & <x>", b: 1234.5, c: "2026-12-01" }, { a: "", b: null, c: null }],
    columns: [
      { header: "Ad", value: (r) => r.a },
      { header: "Məbləğ", value: (r) => r.b, type: "money" },
      { header: "Tarix", value: (r) => r.c, type: "date" },
    ],
  });
  const book = XLSX.read(bytes, { type: "array" });
  assert.deepEqual(book.SheetNames, ["Satış"]);
  const { B2, C2 } = book.Sheets["Satış"];
  assert.deepEqual([B2.t, B2.v, C2.t, C2.v], ["n", 1234.5, "n", 46357]);
  const rows = await readSpreadsheetRows(new File([bytes], "satis.xlsx"));
  assert.deepEqual(rows[0], ["Ad", "Məbləğ", "Tarix"]);
  assert.equal(rows[1][0], "Şüşə & <x>");
});

test("export: the trial balance's rows become a sheet with a header", () => {
  const sheet = XLSX.utils.json_to_sheet([{ Kod: "221", Debet: 10.5 }, { Kod: "531", Debet: 0 }]);
  assert.deepEqual(XLSX.utils.sheet_to_json(sheet, { header: 1 }), [["Kod", "Debet"], ["221", 10.5], ["531", 0]]);
});

test("the browser build has every function the app calls", async () => {
  const esm = await import(new URL("../node_modules/xlsx/xlsx.mjs", import.meta.url));
  for (const name of ["read", "write", "writeFile"]) assert.equal(typeof esm[name], "function", name);
  for (const name of ["aoa_to_sheet", "json_to_sheet", "sheet_to_json", "book_new", "book_append_sheet"]) assert.equal(typeof esm.utils[name], "function", name);
  assert.equal(typeof esm.CFB.read, "function");
  assert.equal(typeof esm.CFB.write, "function");
});
