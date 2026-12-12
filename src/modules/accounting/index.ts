/**
 * Public API of the accounting module. Other code imports accounting only from
 * here (`@/modules/accounting`), never from its components/, lib/ or actions/.
 *
 * No other module uses accounting's screens. The ledger engine that sales, purchases,
 * payroll, expenses and production post to (journal, chart of accounts, accounts and
 * transactions, GL posting, partner balances; src/lib/finance and src/lib/accounting)
 * stays in core. This module owns the cash & bank, payments, finance, opening balances
 * and financial report screens.
 */
/** CASH_TRANSFERS (TR-1): the flag's provider (root layout) and hook (shell menu). */
export { CashTransfersProvider, useCashTransfersFlag } from "./components/cashTransfers/CashTransfersFlag";
/** OWNER_FUNDS (OWN-1): the flag's provider (root layout) and hook (shell menu). */
export { OwnerFundsProvider, useOwnerFundsFlag } from "./components/ownerFunds/OwnerFundsFlag";
export { VatGlProvider, useVatGlFlag } from "./components/vatSettlement/VatGlFlag";
/** COA_SETTINGS (COA-4): the flag's provider (root layout) and hook (settings menu). */
export { CoaSettingsProvider, useCoaSettingsFlag } from "./components/coaSettings/CoaSettingsFlag";
export { CostCentersProvider, useCostCentersFlag } from "./components/costCenters/CostCentersFlag";
export { BudgetProvider, useBudgetFlag, useBudgetMenu } from "./components/budget/BudgetFlag";
export { DocumentCostCenterFields, useCostCenterPicker } from "./components/costCenters/DocumentCostCenterFields";
