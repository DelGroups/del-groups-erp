/** Screens of the accounting module, for the thin route files in src/app. */
export { default as OpeningBalancesPage } from "./components/OpeningBalancesPage";
export { default as FinancialReportPage } from "./components/FinancialReportPage";
export { default as GlFinancialReportsPage } from "./components/GlFinancialReportsPage";
export { default as TrialBalancePage } from "./components/TrialBalancePage";
export { default as PartnerReconciliationPage } from "./components/PartnerReconciliationPage";
/** Accounting screens on the view engine. */
export { FinanceLedgerScreen, CashBankScreen, PaymentsScreen } from "./components/AccountingScreens";
/** PARTNER_LEDGERS (LED-3): the partner statement. */
export { default as PartnerStatementPage } from "./components/partnerStatement/PartnerStatementPage";
/** PARTNER_LEDGERS (LED-3): the partner page's Ledger tab. */
export { default as PartnerStatementPanel } from "./components/partnerStatement/PartnerStatementPanel";
/** UI lab (?frame=statement): the partner statement with sample data. */
export { default as PartnerStatementLab } from "./components/partnerStatement/PartnerStatementLab";
/** PARTNER_LEDGERS (LED-4): debtors, creditors, net and turnover per partner. */
export { default as DebtorCreditorPage } from "./components/debtorReports/DebtorCreditorPage";
/** OWNER_FUNDS (OWN-1): owner / founder money (capital, loans, drawings). */
export { default as OwnerFundsPage } from "./components/ownerFunds/OwnerFundsPage";
/** VAT_GL (VAT-2): VAT settlement (input VAT offset, VAT paid to the budget). */
export { default as VatSettlementPage } from "./components/vatSettlement/VatSettlementPage";
/** CASH_TRANSFERS (TR-1): transfers between cash and bank accounts. */
export { default as CashTransfersPage } from "./components/cashTransfers/CashTransfersPage";
export { default as CashTransferDetailPage } from "./components/cashTransfers/CashTransferDetailPage";
/** UI lab (?frame=debtors): the debtor report with sample data. */
export { default as DebtorReportsLab } from "./components/debtorReports/DebtorReportsLab";
/** MULTI_CURRENCY (CUR-1): exchange rates. */
export { default as ExchangeRatesPage } from "./components/currency/ExchangeRatesPage";
/** COA_SETTINGS (COA-4): the chart of accounts settings page. */
export { default as CoaSettingsPage } from "./components/coaSettings/CoaSettingsPage";
/** COST_CENTERS (CC-1): analytic dimensions settings (Şöbə, Layihə, split rules). */
export { default as CostCentersPage } from "./components/costCenters/CostCentersPage";
/** COST_CENTERS (CC-3): the P&L by Şöbə / Layihə. */
export { default as PlByDimensionPage } from "./components/costCenters/PlByDimensionPage";
export { default as AssignOldDocumentsPage } from "./components/costCenters/AssignOldDocumentsPage";
/** BUDGET (B1): the yearly budget (cycles, CEO board), one unit's request, control settings. */
export { default as BudgetHomePage } from "./components/budget/BudgetHomePage";
export { default as BudgetRequestPage } from "./components/budget/BudgetRequestPage";
export { default as BudgetControlPage } from "./components/budget/BudgetControlPage";
