import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Inter, Space_Grotesk } from "next/font/google";
import "./globals.css";
import AuthProvider from "@/components/auth/AuthProvider";
import QueryProvider from "@/components/providers/QueryProvider";
import SonnerProvider from "@/components/providers/SonnerProvider";
import LegacyModalEscape from "@/components/ui/LegacyModalEscape";
import I18nProvider from "@/i18n/I18nProvider";
import ThemeProvider from "@/theme/ThemeProvider";
import { TableColumnResizer } from "@/components/ui/TableColumnResizer";
import { DEFAULT_THEME, THEME_STORAGE_KEY } from "@/theme/types";
import { publicConfigScript, toPublicTenantConfig } from "@/lib/tenant/config";
import { getServerTenant } from "@/lib/tenant/server";
import ReadOnlyBanner from "@/components/tenant/ReadOnlyBanner";
import { NewUiProvider, type NewUiServerValue } from "@/components/shell/NewUiProvider";
import { isNewCrmEnabled } from "@/lib/features/newCrm";
import { isNewImportsEnabled } from "@/lib/features/newImports";
import { isSettingsV2Enabled } from "@/lib/features/settingsV2";
import { isNewHomeEnabled, newHomeAudience } from "@/lib/features/newHome";
import { isUiUnifiedEnabled, uiUnifiedAudience } from "@/lib/features/uiUnified";
import { isListColumnsEnabled } from "@/lib/features/listColumns";
import { ListColumnsFlagProvider } from "@/components/lists/ListColumnsFlag";
import { isUiLabOpen, isUiStandardEnabled } from "@/lib/features/uiStandard";
import { UiStandardProvider } from "@/design-system/components/UiStandard";
import { isInvoiceToolsEnabled } from "@/lib/features/invoiceTools";
import { isDeliveryActEnabled } from "@/lib/features/deliveryAct";
import { DeliveryActProvider } from "@/components/deliveryAct/DeliveryActFlag";
import { InvoiceToolsProvider } from "@/components/invoices/InvoiceToolsFlag";
import { isDocDateChangeEnabled } from "@/lib/features/docDateChange";
import { DocDateChangeProvider } from "@/components/documents/DocDateChangeFlag";
import { isLotTrackingEnabled, lotTrackingAudience } from "@/lib/features/lotTracking";
import { CountTeamProvider, LotTrackingProvider } from "@/modules/inventory";
import { isAccountingGuardEnabled } from "@/lib/features/accountingGuard";
import { isGuardAgentFlagOn } from "@/lib/guard/agentConfig";
import { assistantAudience, isAssistantDeliOn, isAssistantV2On } from "@/lib/assistant/config";
import { AssistantProvider } from "@/components/assistant/AssistantProvider";
import { AccountingGuardProvider } from "@/components/guard/AccountingGuardFlag";
import { isCountTeamEnabled } from "@/lib/features/countTeam";
import { isPartnerLedgersEnabled, partnerLedgersAudience } from "@/lib/features/partnerLedgers";
import { PartnerLedgersProvider } from "@/components/reports/PartnerLedgersFlag";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import { loadBrandColor } from "@/design-system/server";
import LimitBanner from "@/components/limits/LimitBanner";
import { PRODUCT_DESCRIPTION, PRODUCT_NAME } from "@/lib/brand";
import { getPublicCompanyInfo } from "@/lib/company/server";
import { CompanyInfoProvider } from "@/hooks/useCompanyProfile";
import { EnabledModulesProvider } from "@/hooks/useEnabledModules";
import { getEnabledModules } from "@/lib/modules/server";
import { isCashTransfersEnabled } from "@/lib/features/cashTransfers";
import { BudgetProvider, CashTransfersProvider, CoaSettingsProvider, CostCentersProvider, OwnerFundsProvider, VatGlProvider } from "@/modules/accounting";
import { isVatGlEnabled } from "@/lib/features/vatGl";
import { isVatUnifiedEnabled } from "@/lib/features/vatUnified";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import { MultiCurrencyProvider } from "@/components/currency/MultiCurrencyFlag";
import { VatUnifiedProvider } from "@/components/invoices/VatUnifiedFlag";
import { isDuplicateWarningEnabled } from "@/lib/features/duplicateWarning";
import { isPiecesGeneralEnabled } from "@/lib/features/piecesGeneral";
import { PiecesGeneralProvider } from "@/components/products/PiecesGeneral";
import { DuplicateWarningProvider } from "@/components/duplicates/DuplicateWarning";
import { isPartyLookupEnabled } from "@/lib/features/partyLookup";
import { PartyLookupProvider } from "@/components/lookups/PartyLookupProvider";
import { isPartyBalancesEnabled } from "@/lib/features/partyBalances";
import { PartyBalancesProvider } from "@/components/partners/PartyBalances";
import { isPartyDocumentsEnabled } from "@/lib/features/partyDocuments";
import { PartyDocumentsProvider } from "@/components/partners/PartyDocumentsFlag";
import { isPartyScreenEnabled } from "@/lib/features/partyScreen";
import { PartyScreenProvider } from "@/components/partners/PartyScreenFlag";
import { isOwnerFundsEnabled } from "@/lib/features/ownerFunds";
import { isCoaSettingsEnabled } from "@/lib/features/coaSettings";
import { isCostCentersEnabled } from "@/lib/features/costCenters";
import { isBudgetEnabled } from "@/lib/features/budget";
import { isStockTransfersV2Enabled } from "@/lib/features/stockTransfersV2";
import { StockTransfersV2Provider } from "@/modules/inventory";
import { GlobalSearchProvider } from "@/components/search/GlobalSearch";
import { isGlobalSearchDocsEnabled, isGlobalSearchEnabled } from "@/lib/features/globalSearch";

const inter = Inter({
  subsets: ["latin", "latin-ext"],
  variable: "--font-sans",
  display: "swap",
});

/** The DEL ERP name and the headlines of the sign-in pages. */
const spaceGrotesk = Space_Grotesk({
  subsets: ["latin", "latin-ext"],
  variable: "--font-brand",
  // No Cyrillic in this font: Russian text takes the next family, not an Arial resized to fit.
  adjustFontFallback: false,
  display: "swap",
});

const themeInitScript = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}")||"${DEFAULT_THEME}";document.documentElement.setAttribute("data-theme",t);}catch(e){document.documentElement.setAttribute("data-theme","${DEFAULT_THEME}");}})();`;

export const metadata: Metadata = {
  title: {
    default: PRODUCT_NAME,
    template: `%s | ${PRODUCT_NAME}`,
  },
  description: PRODUCT_DESCRIPTION,
  applicationName: PRODUCT_NAME,
  appleWebApp: {
    capable: true,
    title: PRODUCT_NAME,
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
      { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F8FAFC" },
    { media: "(prefers-color-scheme: dark)", color: "#0F172A" },
  ],
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Read per request (not at build), so the browser gets this tenant's
  // Supabase config before any client code runs.
  const requestHeaders = await headers();
  const tenant = getServerTenant(requestHeaders);
  const supabaseConfigScript = publicConfigScript(toPublicTenantConfig(tenant.config));
  // Company name for the first paint and the login page (cached per tenant).
  // Also the modules in the tenant's plan, so menus and widgets are right on the first paint.
  const [companyInfo, enabledModuleSet] = await Promise.all([
    getPublicCompanyInfo(requestHeaders),
    getEnabledModules(requestHeaders),
  ]);
  const enabledModules = [...enabledModuleSet];
  const newUi = await newUiServerValue();
  // UI_STANDARD (UI-1): the attribute turns on src/design-system/ui-standard.css.
  const uiStandard = isUiStandardEnabled();

  return (
    <html lang="az" dir="ltr" data-theme={DEFAULT_THEME} data-ui-standard={uiStandard ? "" : undefined} data-ui-lab-open={isUiLabOpen() ? "" : undefined} suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700&display=swap"
        />
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <script dangerouslySetInnerHTML={{ __html: supabaseConfigScript }} />
      </head>
      <body className={`${inter.variable} ${spaceGrotesk.variable} min-h-dvh bg-app font-sans text-app antialiased`}>
        <ThemeProvider>
          <CompanyInfoProvider value={companyInfo}>
            <EnabledModulesProvider value={enabledModules}>
              <AuthProvider>
                <QueryProvider>
                  <I18nProvider>
                    <NewUiProvider value={newUi}>
                      <ListColumnsFlagProvider enabled={isListColumnsEnabled()}>
                        <UiStandardProvider enabled={uiStandard}>
                          {/* INVOICE_TOOLS (INV-1): "New product" in the invoice forms. */}
                          <InvoiceToolsProvider enabled={isInvoiceToolsEnabled()}>
                          {/* DELIVERY_ACT: the delivery act (Təhvil-təslim aktı) from a sales invoice. */}
                          <DeliveryActProvider enabled={isDeliveryActEnabled()}>
                          {/* DOC_DATE_CHANGE (DATE-1): admins change a posted invoice's date in place. */}
                          <DocDateChangeProvider enabled={isDocDateChangeEnabled()}>
                          {/* COUNT_TEAM (INV-4): the count's responsible people from the employee list. */}
                          <CountTeamProvider enabled={isCountTeamEnabled()}>
                          {/* PARTNER_LEDGERS (LED-3): partner statement and debtor reports on the ledger. */}
                          <PartnerLedgersProvider value={{ enabled: isPartnerLedgersEnabled(), audience: partnerLedgersAudience() }}>
                          {/* LOT_TRACKING (LOT-2): lot fields on inbound documents (admins unless LOT_TRACKING_AUDIENCE=all). */}
                          <LotTrackingProvider enabled={isLotTrackingEnabled()} audience={lotTrackingAudience()}>
                          {/* ACCOUNTING_GUARD (GUARD-2): the "Find duplicate or wrong names" button, admins only. */}
                          <AccountingGuardProvider enabled={isAccountingGuardEnabled()} ai={isGuardAgentFlagOn()}>
                          {/* ASSISTANT_V2 (AST-2): the new assistant panel and avatar, admins unless ASSISTANT_V2_AUDIENCE=all. */}
                          <AssistantProvider value={{ enabled: isAssistantV2On(), audience: assistantAudience(), deli: isAssistantDeliOn() }}>
                          {/* CASH_TRANSFERS (TR-1): money transfers between cash and bank accounts. */}
                          <CashTransfersProvider enabled={isCashTransfersEnabled()}>
                          {/* OWNER_FUNDS (OWN-1): owner / founder money. */}
                          <OwnerFundsProvider enabled={isOwnerFundsEnabled()}>
                          {/* GLOBAL_SEARCH (SEARCH-1): the command palette also finds documents, partners and products. */}
                          <GlobalSearchProvider enabled={isGlobalSearchEnabled()} docs={isGlobalSearchDocsEnabled()}>
                          {/* STOCK_TRANSFERS_V2 (STK-1): transfer list, document page and cancel. */}
                          <StockTransfersV2Provider enabled={isStockTransfersV2Enabled()}>
                          {/* COA_SETTINGS (COA-4): the chart of accounts settings page. */}
                          <CoaSettingsProvider enabled={isCoaSettingsEnabled()}>
                          {/* COST_CENTERS (CC-1): the analytic dimensions settings page. */}
                          <CostCentersProvider enabled={isCostCentersEnabled()}>
                          {/* BUDGET (B1): the yearly budget link in the Finance menu. */}
                          <BudgetProvider enabled={isBudgetEnabled()}>
                          {/* VAT_GL (VAT-1): the VAT settlement link in the Finance menu. */}
                          <VatGlProvider enabled={isVatGlEnabled()}>
                          {/* VAT_UNIFIED (VAT-U1): VAT inside the sales line prices, no official/unofficial switch. */}
                          <VatUnifiedProvider enabled={isVatUnifiedEnabled()}>
                          {/* MULTI_CURRENCY (CUR-1): exchange rates and the currency of cash and bank accounts. */}
                          <MultiCurrencyProvider enabled={isMultiCurrencyEnabled()}>
                          {/* DUPLICATE_WARNING (DUP-1): similar products / customers / suppliers / partners before create. */}
                          <DuplicateWarningProvider enabled={isDuplicateWarningEnabled()}>
                          {/* PIECES_GENERAL: any product sold with cutting, its pieces in any warehouse, a price per unit. */}
                          <PiecesGeneralProvider enabled={isPiecesGeneralEnabled()}>
                          {/* PARTY_LOOKUP (PARTY-7): customer / supplier lookups find other counterparties and add the role. */}
                          <PartyLookupProvider enabled={isPartyLookupEnabled()}>
                          {/* PARTY_BALANCES (PARTY-8): customer / supplier lists show the partner ledger balance. */}
                          <PartyBalancesProvider enabled={isPartyBalancesEnabled()}>
                          {/* PARTY_DOCUMENTS (PARTY-9): e-Qaimə and invoice files take the VÖEN of the counterparty. */}
                          <PartyDocumentsProvider enabled={isPartyDocumentsEnabled()}>
                          {/* PARTY_SCREEN (party plan row 9): the one counterparty list and card in the menu. */}
                          <PartyScreenProvider enabled={isPartyScreenEnabled()}>
                            {tenant.status === "read_only" ? <ReadOnlyBanner /> : null}
                            {/* Plan limits exist only for control-plane tenants (multi-tenant mode). */}
                            {tenant.status !== null ? <LimitBanner /> : null}
                            {children}
                            <SonnerProvider />
                            {/* Escape closes the old dialogs (UI-7 live check, audit OVL-01). */}
                            <LegacyModalEscape />
                            <TableColumnResizer />
                          </PartyScreenProvider>
                          </PartyDocumentsProvider>
                          </PartyBalancesProvider>
                          </PartyLookupProvider>
                          </PiecesGeneralProvider>
                          </DuplicateWarningProvider>
                          </MultiCurrencyProvider>
                          </VatUnifiedProvider>
                          </VatGlProvider>
                          </BudgetProvider>
                          </CostCentersProvider>
                          </CoaSettingsProvider>
                          </StockTransfersV2Provider>
                          </GlobalSearchProvider>
                          </OwnerFundsProvider>
                          </CashTransfersProvider>
                          </AssistantProvider>
                          </AccountingGuardProvider>
                          </LotTrackingProvider>
                          </PartnerLedgersProvider>
                          </CountTeamProvider>
                          </DocDateChangeProvider>
                          </DeliveryActProvider>
                          </InvoiceToolsProvider>
                        </UiStandardProvider>
                      </ListColumnsFlagProvider>
                    </NewUiProvider>
                  </I18nProvider>
                </QueryProvider>
              </AuthProvider>
            </EnabledModulesProvider>
          </CompanyInfoProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

/** What the shell needs on the first paint: the tenant brand colour and the feature flags. */
async function newUiServerValue(): Promise<NewUiServerValue> {
  const client = await createSupabaseServerClient();
  return {
    brand: await loadBrandColor(client as unknown as Parameters<typeof loadBrandColor>[0]),
    newCrm: isNewCrmEnabled(),
    newImports: isNewImportsEnabled(),
    settingsV2: isSettingsV2Enabled(),
    newHome: { enabled: isNewHomeEnabled(), audience: newHomeAudience() },
    uiUnified: { enabled: isUiUnifiedEnabled(), audience: uiUnifiedAudience() },
  };
}
