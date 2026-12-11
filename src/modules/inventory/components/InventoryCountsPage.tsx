"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import Button from "@/components/ui/button";
import Input from "@/components/ui/input";
import Select from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Modal } from "@/components/ui/modal";
import { useI18n } from "@/i18n/I18nProvider";
import { useAuth } from "@/components/auth/AuthProvider";
import { createInventoryCountAction, fetchInventoryCountWarehousesAction, fetchWarehouseCategoriesAction } from "../actions/inventoryCount";
import { type InventoryCountOption, type WarehouseCategoryPath } from "../lib/inventoryCountTypes";
import { countToday, isBackdated } from "../lib/inventoryCountDates";
import { useCountTeam } from "./CountTeamFlag";
import { CountTeamPicker, useCountEmployeeOptions } from "./CountTeamPicker";

/** "Backdated · <date>" next to a count whose book quantities are taken at the end of a past day. */
export function BackdatedBadge({ date }: { date: string }) {
  const { t } = useI18n();
  return <Badge variant="warning">{t("inventoryCount.backdatedBadge", { date })}</Badge>;
}

/**
 * Mounted only while open, so every opening starts from a clean form.
 * Scope cascades Anbar → Kateqoriya → Alt kateqoriya; each list is built from
 * get_warehouse_active_categories: every category with stockable products, stocked or not.
 * The date is today for everyone; admins may pick a past date (backdated count) after a warning.
 */
export function CreateCountModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const today = countToday();
  const [warehouses, setWarehouses] = useState<InventoryCountOption[]>([]);
  const [warehouseId, setWarehouseId] = useState("");
  const [paths, setPaths] = useState<WarehouseCategoryPath[]>([]);
  const [pathsLoading, setPathsLoading] = useState(false);
  const [category, setCategory] = useState("");
  const [subcategory, setSubcategory] = useState("");
  const [countDate, setCountDate] = useState(today);
  const [confirmBackdate, setConfirmBackdate] = useState(false);
  const backdated = isBackdated(countDate, today);
  const [responsible, setResponsible] = useState("");
  // COUNT_TEAM (INV-4): the responsible people from the employee list instead of free text.
  const countTeam = useCountTeam();
  const employees = useCountEmployeeOptions(countTeam);
  const [team, setTeam] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Ignores a slow response for a warehouse the user already switched away from.
  const pathsRequest = useRef(0);

  const loadPaths = useCallback(async (id: string) => {
    const request = ++pathsRequest.current;
    setPaths([]);
    if (!id) return;
    setPathsLoading(true);
    const result = await fetchWarehouseCategoriesAction(id);
    if (request !== pathsRequest.current) return;
    setPathsLoading(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setPaths(result.data || []);
  }, []);

  useEffect(() => {
    void fetchInventoryCountWarehousesAction().then((result) => {
      if (!result.success) {
        setError(result.error);
        return;
      }
      const list = result.data || [];
      setWarehouses(list);
      if (list[0]) {
        setWarehouseId(list[0].id);
        void loadPaths(list[0].id);
      }
    });
  }, [loadPaths]);

  const handleWarehouseChange = (id: string) => {
    setWarehouseId(id);
    setCategory("");
    setSubcategory("");
    setError(null);
    void loadPaths(id);
  };

  const categories = useMemo(() => {
    const totals = new Map<string, number>();
    for (const path of paths) {
      totals.set(path.category_name, (totals.get(path.category_name) || 0) + path.product_count);
    }
    return Array.from(totals, ([name, count]) => ({ name, count }));
  }, [paths]);

  const subcategories = useMemo(
    () =>
      paths
        .filter((path) => path.category_name === category && path.subcategory_name)
        .map((path) => ({ name: path.subcategory_name as string, count: path.product_count })),
    [paths, category]
  );

  const handleCreate = async () => {
    if (backdated && !confirmBackdate) {
      setConfirmBackdate(true);
      return;
    }
    setConfirmBackdate(false);
    setSaving(true);
    setError(null);
    const result = await createInventoryCountAction({
      count_date: countDate,
      warehouse_id: warehouseId,
      category_name: category || null,
      subcategory_name: category ? subcategory || null : null,
      ...(countTeam ? { responsible_employee_ids: team } : { responsible_name: responsible }),
      notes,
    });
    setSaving(false);
    if (!result.success || !result.data) {
      // Date rule errors come back as i18n keys.
      setError(result.success ? null : result.error.startsWith("inventoryCount.") ? t(result.error) : result.error);
      return;
    }
    onCreated(result.data.id);
  };

  return (
    <Modal
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={t("inventoryCount.createTitle")}
      description={t("inventoryCount.createHint")}
      className="max-w-lg"
      footer={
        <>
          <Button appearance="outline" color="secondary" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void handleCreate()} loading={saving} disabled={!warehouseId || pathsLoading}>
            {t("inventoryCount.create")}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="erp-label">{t("inventoryCount.warehouse")}</label>
          <UnifiedControl>
            <Select value={warehouseId} onChange={(e) => handleWarehouseChange(e.target.value)}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </UnifiedControl>
        </div>
        <div>
          <label className="erp-label">{t("inventoryCount.category")}</label>
          <UnifiedControl>
            <Select
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setSubcategory("");
              }}
              disabled={pathsLoading || categories.length === 0}
            >
              <option value="">
                {pathsLoading ? t("inventoryCount.loadingCategories") : t("inventoryCount.allCategories")}
              </option>
              {categories.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.count})
                </option>
              ))}
            </Select>
          </UnifiedControl>
        </div>
        <div>
          <label className="erp-label">{t("inventoryCount.subcategory")}</label>
          <UnifiedControl>
            <Select
              value={subcategory}
              onChange={(e) => setSubcategory(e.target.value)}
              disabled={!category || subcategories.length === 0}
            >
              <option value="">{t("inventoryCount.allSubcategories")}</option>
              {subcategories.map((sc) => (
                <option key={sc.name} value={sc.name}>
                  {sc.name} ({sc.count})
                </option>
              ))}
            </Select>
          </UnifiedControl>
        </div>
        {!pathsLoading && warehouseId && categories.length === 0 ? (
          <p className="text-xs text-app-muted sm:col-span-2">{t("inventoryCount.noCategoriesInWarehouse")}</p>
        ) : null}
        <div>
          <label className="erp-label">{t("inventoryCount.countDate")}</label>
          <UnifiedControl>
            <Input
              type="date"
              value={countDate}
              max={today}
              readOnly={!isAdmin}
              aria-describedby="count-date-hint"
              onChange={(e) => setCountDate(e.target.value || today)}
            />
          </UnifiedControl>
          {!isAdmin ? (
            <p id="count-date-hint" className="mt-1 text-xs text-app-muted">
              {t("inventoryCount.dateTodayOnly")}
            </p>
          ) : null}
        </div>
        {countTeam ? (
          <div className="min-w-0 sm:col-span-2">
            <label className="erp-label" htmlFor="count-team">
              {t("inventoryCount.responsible")}
            </label>
            <CountTeamPicker
              id="count-team"
              value={team}
              onChange={setTeam}
              options={employees.options}
              loading={employees.loading}
              error={employees.error}
              onEmployeeCreated={employees.add}
            />
          </div>
        ) : (
          <div>
            <label className="erp-label">{t("inventoryCount.responsible")}</label>
            <Input value={responsible} onChange={(e) => setResponsible(e.target.value)} />
          </div>
        )}
        <div className="sm:col-span-2">
          <label className="erp-label">{t("inventoryCount.notes")}</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="app-input w-full resize-none text-sm"
          />
        </div>
        {backdated ? (
          <Alert variant="warning" className="sm:col-span-2" id="count-date-hint">
            {t("inventoryCount.backdatedWarning")}
          </Alert>
        ) : null}
        {error ? <p className="text-sm text-rose-600 sm:col-span-2">{error}</p> : null}
      </div>
      <Modal
        open={confirmBackdate}
        onOpenChange={(next) => (next || saving ? undefined : setConfirmBackdate(false))}
        title={t("inventoryCount.backdatedConfirmTitle")}
        className="max-w-md"
        footer={
          <>
            <Button appearance="outline" color="secondary" onClick={() => setConfirmBackdate(false)} disabled={saving}>
              {t("common.cancel")}
            </Button>
            <Button color="warning" onClick={() => void handleCreate()} loading={saving}>
              {t("inventoryCount.create")}
            </Button>
          </>
        }
      >
        <p className="text-sm text-app">{t("inventoryCount.backdatedConfirm", { date: countDate })}</p>
      </Modal>
    </Modal>
  );
}
