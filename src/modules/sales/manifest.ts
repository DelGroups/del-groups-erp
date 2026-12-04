import { defineModule } from "../types";

export default defineModule({
  id: "sales",
  name: "Sales",
  version: "1.0.0",
  depends: ["core", "inventory", "accounting", "contracts"],
  permissions: ["can_view_sales", "can_create_invoice", "can_edit_sales", "can_delete_sales", "can_edit_posted_sales", "can_change_vat"],
  matrix: [
    { group: "sales", key: "view", label: "Satışları görmək", labelKey: "sales.permissions.view", legacyKey: "can_view_sales", order: 10 },
    { group: "sales", key: "create", label: "Satış fakturası yaratmaq", labelKey: "sales.permissions.create", legacyKey: "can_create_invoice", order: 20 },
    { group: "sales", key: "edit", label: "Satışları redaktə etmək", labelKey: "sales.permissions.edit", legacyKey: "can_edit_sales", order: 30 },
    { group: "sales", key: "delete", label: "Satışları silmək", labelKey: "sales.permissions.delete", legacyKey: "can_delete_sales", order: 40 },
    // Fix F1: change a posted invoice (reversed and posted again). Admins always; nobody else by default.
    {
      group: "sales",
      key: "edit_posted",
      label: "Təsdiqlənmiş satış fakturasını dəyişmək",
      labelKey: "invoice.amend.permissionSales",
      legacyKey: "can_edit_posted_sales",
      order: 50,
    },
    // VAT-U1 (VAT_UNIFIED): set a sales line's VAT to 0, with a reason. Admins always; nobody else by default.
    {
      group: "sales",
      key: "change_vat",
      label: "ƏDV-ni dəyişmək (ƏDV-siz satış)",
      labelKey: "invoice.vatUnified.permission",
      legacyKey: "can_change_vat",
      order: 60,
    },
  ],
  menus: [
    { path: "/sales", label: "nav.items.sales", icon: "ShoppingCart", section: "trade", order: 10, keywords: ["invoice", "faktura"] },
  ],
  routes: [
    { prefix: "/sales/new", permission: "can_create_invoice" },
    { prefix: "/sales", permission: "can_view_sales" },
    { prefix: "/reports/sales", permission: "can_view_reports" },
  ],
  aiTools: ["list_sales", "get_sale"],
  settings: [],
});
