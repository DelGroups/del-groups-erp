const UTF8_BOM = "\uFEFF";

export function withUtf8Bom(content: string): string {
  return content.startsWith(UTF8_BOM) ? content : `${UTF8_BOM}${content}`;
}

export function downloadTextFile(
  filename: string,
  content: string,
  mime = "text/csv;charset=utf-8"
): void {
  const blob = new Blob([withUtf8Bom(content)], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadJsonFile(filename: string, data: unknown): void {
  const content = JSON.stringify(data, null, 2);
  downloadTextFile(filename, content, "application/json;charset=utf-8");
}

/** RFC4180-aware CSV row parser */
export function parseCsvRows(text: string): string[][] {
  const normalized = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i];
    const next = normalized[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        cell += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n" || (char === "\r" && next === "\n")) {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
      if (char === "\r") i += 1;
    } else if (char !== "\r") {
      cell += char;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.length > 0));
}

export function rowsToCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const escape = (value: string | number | null | undefined): string => {
    const str = value == null ? "" : String(value);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  return [headers.map(escape).join(","), ...rows.map((r) => r.map(escape).join(","))].join("\n");
}

export async function readFileAsText(file: File): Promise<string> {
  return file.text();
}

export interface SpreadsheetContent {
  /** Cells as text, the way Excel shows them; long whole numbers (barcodes) with all their digits. */
  rows: string[][];
  /** Cells ("B5") holding a whole number of more than 15 digits: Excel itself has lost the digits after the 15th. */
  lostDigits: string[];
}

/** Excel keeps 15 digits of a number. */
const EXCEL_MAX_NUMBER = 1e15;

type SheetCell = { t?: string; v?: unknown; w?: string };

/**
 * A barcode typed in Excel as a number is shown, and so read, as 8.69E+11: its text becomes the whole
 * number instead. Returns the cells whose digits Excel has already lost.
 */
export function showWholeNumbers(sheet: Record<string, unknown>): string[] {
  const lost: string[] = [];
  for (const [address, value] of Object.entries(sheet)) {
    if (address.startsWith("!")) continue;
    const cell = value as SheetCell;
    if (cell.t !== "n" || typeof cell.v !== "number" || !Number.isInteger(cell.v)) continue;
    if (/^-?\d+(\.\d+)?E\+\d+$/i.test((cell.w ?? "").trim())) cell.w = BigInt(cell.v).toString();
    if (Math.abs(cell.v) >= EXCEL_MAX_NUMBER) lost.push(address);
  }
  return lost;
}

/** The cells in a message: the first few, then "…". */
export function cellList(cells: readonly string[], max = 8): string {
  return cells.length > max ? `${cells.slice(0, max).join(", ")}, …` : cells.join(", ");
}

export async function readSpreadsheetRows(file: File): Promise<string[][]> {
  return (await readSpreadsheet(file)).rows;
}

export async function readSpreadsheet(file: File): Promise<SpreadsheetContent> {
  const ext = file.name.split(".").pop()?.toLowerCase();

  if (ext === "csv" || ext === "txt") {
    const text = await readFileAsText(file);
    return { rows: parseCsvRows(text), lostDigits: [] };
  }

  if (ext === "xlsx" || ext === "xls") {
    const XLSX = await import("xlsx");
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: "array" });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) return { rows: [], lostDigits: [] };
    const sheet = workbook.Sheets[sheetName];
    const lostDigits = showWholeNumbers(sheet);
    const rows = XLSX.utils.sheet_to_json<(string | number | null)[]>(sheet, {
      header: 1,
      defval: "",
      raw: false,
    });
    return { rows: rows.map((row) => row.map((cell) => String(cell ?? "").trim())), lostDigits };
  }

  throw new Error("Unsupported file type");
}
