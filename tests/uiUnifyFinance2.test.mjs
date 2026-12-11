import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("UNIFIED-LOOK-3: report filters, lists and figures look like the sales pages", () => {
  const filters = read("src/components/reports/ReportFiltersPanel.tsx");
  assert.match(filters, /unified \? <UnifiedFilters/);
  assert.match(filters, /<ClassicFilters/, "the classic panel stays while the flag is off");
  for (const key of ["startDate", "endDate", "warehouseId", "category", "employeeId", "onApply"]) {
    assert.ok(filters.slice(filters.indexOf("function UnifiedFilters")).includes(key), `unified filters keep ${key}`);
  }
  for (const path of ["accounting/components/GlFinancialReportsPage", "accounting/components/PartnerReconciliationPage", "accounting/components/OpeningBalancesPage", "inventory/components/InventoryTurnoverPage", "sales/components/SalesReportScreen"]) {
    const source = read(`src/modules/${path}.tsx`);
    const selects = source.match(/<select\b/g)?.length ?? 0;
    const wrapped = source.match(/<UnifiedControl[^>]*>\s*<select\b/g)?.length ?? 0;
    assert.equal(wrapped, selects, `${path}: every select is the shared one`);
  }
  for (const path of ["FinancialReportView", "GlFinancialReportsDashboard"]) {
    assert.match(read(`src/modules/accounting/components/${path}.tsx`), /unified \? \([\s\S]*<KpiCards/);
  }
  assert.doesNotMatch(read("src/modules/accounting/components/FinancialReportPage.tsx"), /createLabel=\{t\("common\.refresh"\)\}/, "refresh is not the primary action");
});
