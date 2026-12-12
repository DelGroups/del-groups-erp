/**
 * ORG-1: the organisation chart, pure logic (no database). The tables hold today's chart: the chart "as of a
 * date" undoes the applied changes dated after it and (ORG-2) plays forward the pending ones (a future rename /
 * move, close, merge or ştat change waits in org_changes with applied_at null until its date). People are dated
 * by their assignments. Mirrors org_unit_head / org_apply_change in 20270108100000_org_structure.sql and
 * 20270109100000_org_scope.sql.
 */

export const ORG_CHART_QUERY_KEY = ["hr", "org-chart"] as const;

export const ORG_CHANGE_TYPES = [
  "head_assign",
  "new_unit",
  "rename_move",
  "merge",
  "close",
  "position_change",
  "employee_transfer",
  "acting_assign",
] as const;
export type OrgChangeType = (typeof ORG_CHANGE_TYPES)[number];
export type OrgHistoryType = OrgChangeType | "initial" | "cancel";

export interface OrgUnit {
  id: string;
  code: string;
  name: string;
  parent_id: string | null;
  default_warehouse_id: string | null;
  closed_on: string | null;
  is_active: boolean;
  sort_order: number;
}

export interface OrgPosition {
  id: string;
  department_id: string;
  title: string;
  is_head: boolean;
  headcount: number;
  sort_order: number;
  is_active: boolean;
}

export interface OrgAssignment {
  id: string;
  position_id: string;
  employee_id: string;
  start_date: string;
  end_date: string | null;
  is_acting: boolean;
  basis?: string | null;
}

export interface OrgChange {
  id: string;
  change_type: OrgHistoryType;
  effective_date: string;
  department_id: string | null;
  payload: Record<string, unknown>;
  basis: string | null;
  created_by: string | null;
  created_at: string;
  /** ORG-2: when it took effect; null = pending. Absent (older data): applied. */
  applied_at?: string | null;
  /** ORG-2: why a due change could not be applied yet. */
  apply_error?: string | null;
}

/** Dates are ISO yyyy-mm-dd, so they compare as strings. */
export function activeOn(a: Pick<OrgAssignment, "start_date" | "end_date">, date: string): boolean {
  return a.start_date <= date && (!a.end_date || a.end_date >= date);
}

/** The head of a unit on a date: the acting deputy first, else the holder of the head position. */
export function unitHeadAt(unitId: string, positions: readonly OrgPosition[], assignments: readonly OrgAssignment[], date: string): { employeeId: string; acting: boolean } | null {
  const heads = new Set(positions.filter((p) => p.department_id === unitId && p.is_head).map((p) => p.id));
  const now = assignments
    .filter((a) => heads.has(a.position_id) && activeOn(a, date))
    .sort((x, y) => Number(y.is_acting) - Number(x.is_acting) || (y.start_date < x.start_date ? -1 : y.start_date > x.start_date ? 1 : 0));
  return now[0] ? { employeeId: now[0].employee_id, acting: now[0].is_acting } : null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Ids of the changes a 'cancel' row cancelled. */
export function cancelledIds(changes: readonly OrgChange[]): Set<string> {
  return new Set(changes.filter((c) => c.change_type === "cancel").map((c) => str(c.payload.change_id)).filter((x): x is string => !!x));
}

const applied = (c: OrgChange) => c.applied_at !== null;

/** Changes still waiting for their date (not cancelled), oldest first: the "Gözləyən dəyişikliklər" list. */
export function pendingChanges(changes: readonly OrgChange[]): OrgChange[] {
  const cancelled = cancelledIds(changes);
  return changes
    .filter((c) => !applied(c) && !cancelled.has(c.id) && c.change_type !== "cancel" && c.change_type !== "initial")
    .sort((a, b) => (a.effective_date === b.effective_date ? (a.created_at < b.created_at ? -1 : 1) : a.effective_date < b.effective_date ? -1 : 1));
}

/** Pending changes that only touch the tables on their date, due by `date`, oldest first: the ones to play forward. */
function dueByDate(changes: readonly OrgChange[], date: string): OrgChange[] {
  return pendingChanges(changes).filter((c) => c.effective_date <= date && ["rename_move", "close", "merge", "position_change"].includes(c.change_type));
}

/** The applied changes dated after `date`, newest first: the ones to undo. */
function laterChanges(changes: readonly OrgChange[], date: string): OrgChange[] {
  return changes
    .filter((c) => c.effective_date > date && c.change_type !== "initial" && c.change_type !== "cancel" && applied(c))
    .sort((a, b) => (a.effective_date === b.effective_date ? (a.created_at < b.created_at ? 1 : -1) : a.effective_date < b.effective_date ? 1 : -1));
}

/** The units as they were (or will be) on `date`. */
export function unitsAsOf(units: readonly OrgUnit[], changes: readonly OrgChange[], date: string): OrgUnit[] {
  const byId = new Map(units.map((u) => [u.id, { ...u }]));
  const hidden = new Set<string>();
  for (const c of laterChanges(changes, date)) {
    const result = rec(c.payload.result);
    const unit = c.department_id ? byId.get(c.department_id) : undefined;
    if (c.change_type === "new_unit" && c.department_id) hidden.add(c.department_id);
    if (c.change_type === "rename_move" && unit) {
      const before = rec(result.before);
      unit.name = str(before.name) ?? unit.name;
      unit.parent_id = str(before.parent_id);
      unit.default_warehouse_id = str(before.default_warehouse_id);
    }
    if ((c.change_type === "close" || c.change_type === "merge") && unit) {
      unit.closed_on = null;
      unit.is_active = true;
    }
    if (c.change_type === "merge" && c.department_id) {
      for (const child of ids(result.units_moved)) {
        const u = byId.get(child);
        if (u) u.parent_id = c.department_id;
      }
    }
  }
  for (const c of dueByDate(changes, date)) {
    const p = c.payload;
    const unit = c.department_id ? byId.get(c.department_id) : undefined;
    if (!unit) continue;
    if (c.change_type === "rename_move") {
      if ("name" in p) unit.name = str(p.name) ?? unit.name;
      if ("parent_id" in p) unit.parent_id = str(p.parent_id);
      if ("default_warehouse_id" in p) unit.default_warehouse_id = str(p.default_warehouse_id);
    }
    if (c.change_type === "close" || c.change_type === "merge") {
      unit.closed_on = c.effective_date;
      unit.is_active = false;
    }
    if (c.change_type === "merge") {
      const target = str(p.target_id);
      for (const u of byId.values()) if (u.parent_id === unit.id && u.id !== target) u.parent_id = target;
    }
  }
  return [...byId.values()].filter((u) => !hidden.has(u.id) && (u.closed_on ? u.closed_on > date : u.is_active));
}

/** The positions as they were (or will be) on `date`, for the units shown then. */
export function positionsAsOf(positions: readonly OrgPosition[], changes: readonly OrgChange[], date: string, units: readonly OrgUnit[]): OrgPosition[] {
  const byId = new Map(positions.map((p) => [p.id, { ...p }]));
  const hidden = new Set<string>();
  const reopened = new Set<string>();
  for (const c of laterChanges(changes, date)) {
    const result = rec(c.payload.result);
    const id = str(result.position_id);
    const pos = id ? byId.get(id) : undefined;
    if (c.change_type === "position_change" && id) {
      if (result.created === true) hidden.add(id);
      else if (pos) {
        const before = rec(result.before);
        pos.title = str(before.title) ?? pos.title;
        if (typeof before.headcount === "number") pos.headcount = before.headcount;
        if (before.is_active === true) pos.is_active = true;
      }
    }
    if (c.change_type === "new_unit") {
      const head = str(result.head_position_id);
      if (head) hidden.add(head);
    }
    if (c.change_type === "merge" && c.department_id) {
      for (const moved of ids(result.positions_moved)) {
        const p = byId.get(moved);
        if (p) p.department_id = c.department_id;
      }
    }
    if ((c.change_type === "merge" || c.change_type === "close") && c.department_id) reopened.add(c.department_id);
  }
  for (const c of dueByDate(changes, date)) {
    const p = c.payload;
    if (c.change_type === "position_change") {
      const id = str(p.position_id);
      const pos = id ? byId.get(id) : undefined;
      if (pos) {
        if (str(p.title)) pos.title = str(p.title) as string;
        if (typeof p.headcount === "number") pos.headcount = p.headcount;
        if (p.is_active === false) pos.is_active = false;
      } else if (!id && c.department_id) {
        const synthetic: OrgPosition = { id: `pending:${c.id}`, department_id: c.department_id, title: str(p.title) ?? "", is_head: false, headcount: typeof p.headcount === "number" ? p.headcount : 1, sort_order: 1_000_000, is_active: true };
        byId.set(synthetic.id, synthetic);
      }
    }
    if (c.change_type === "merge" && c.department_id) {
      const target = str(p.target_id);
      for (const pos of byId.values()) {
        if (pos.department_id !== c.department_id) continue;
        if (pos.is_head) hidden.add(pos.id);
        else if (target) pos.department_id = target;
      }
    }
  }
  const shown = new Set(units.map((u) => u.id));
  return [...byId.values()].filter((p) => !hidden.has(p.id) && shown.has(p.department_id) && (p.is_active || reopened.has(p.department_id)));
}

export interface OrgTreeNode {
  unit: OrgUnit;
  children: OrgTreeNode[];
}

/** Units into a tree (a unit whose parent is not shown becomes a root). */
export function buildOrgTree(units: readonly OrgUnit[]): OrgTreeNode[] {
  const shown = new Set(units.map((u) => u.id));
  const order = (a: OrgUnit, b: OrgUnit) => a.sort_order - b.sort_order || a.name.localeCompare(b.name);
  const sorted = [...units].sort(order);
  const make = (u: OrgUnit): OrgTreeNode => ({ unit: u, children: sorted.filter((c) => c.parent_id === u.id).map(make) });
  return sorted.filter((u) => !u.parent_id || !shown.has(u.parent_id)).map(make);
}

export interface PositionRow {
  position: OrgPosition;
  holders: string[];
  filled: number;
  vacant: number;
}

/** The ştat table of a unit on a date: holders (not deputies) of each position and the empty places. */
export function staffing(unitId: string, positions: readonly OrgPosition[], assignments: readonly OrgAssignment[], date: string): PositionRow[] {
  return positions
    .filter((p) => p.department_id === unitId)
    .sort((a, b) => Number(b.is_head) - Number(a.is_head) || a.sort_order - b.sort_order || a.title.localeCompare(b.title))
    .map((position) => {
      const holders = assignments.filter((a) => a.position_id === position.id && !a.is_acting && activeOn(a, date)).map((a) => a.employee_id);
      return { position, holders, filled: holders.length, vacant: Math.max(0, position.headcount - holders.length) };
    });
}

/** Units under a unit (all levels), to keep a unit from being moved under itself. */
export function descendants(unitId: string, units: readonly OrgUnit[]): Set<string> {
  const out = new Set<string>();
  const walk = (id: string) => {
    for (const u of units) {
      if (u.parent_id === id && !out.has(u.id)) {
        out.add(u.id);
        walk(u.id);
      }
    }
  };
  walk(unitId);
  return out;
}

export interface OrgChangeForm {
  type: OrgChangeType | null;
  date: string;
  basis: string;
  departmentId: string | null;
  name: string;
  parentId: string | null;
  warehouseId: string | null;
  targetId: string | null;
  employeeId: string | null;
  positionId: string | null;
  title: string;
  headcount: string;
  endDate: string;
}

export const EMPTY_ORG_CHANGE: OrgChangeForm = {
  type: null,
  date: "",
  basis: "",
  departmentId: null,
  name: "",
  parentId: null,
  warehouseId: null,
  targetId: null,
  employeeId: null,
  positionId: null,
  title: "",
  headcount: "1",
  endDate: "",
};

export type OrgFormField = "type" | "date" | "department" | "name" | "target" | "employee" | "position" | "title" | "headcount" | "endDate" | "parent";

/** Field errors (i18n keys under orgChart.errors) before the form is sent; the database checks again. */
export function validateOrgChange(form: OrgChangeForm, units: readonly OrgUnit[] = []): Partial<Record<OrgFormField, string>> {
  const e: Partial<Record<OrgFormField, string>> = {};
  if (!form.type) e.type = "typeRequired";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) e.date = "dateRequired";
  const needsUnit = form.type && form.type !== "new_unit" && form.type !== "employee_transfer";
  if (needsUnit && !form.departmentId) e.department = "unitRequired";
  if (form.type === "new_unit" && !form.name.trim()) e.name = "nameRequired";
  if (form.type === "rename_move") {
    if (!form.name.trim()) e.name = "nameRequired";
    if (form.departmentId && form.parentId && (form.parentId === form.departmentId || descendants(form.departmentId, units).has(form.parentId))) e.parent = "cycle";
  }
  if (form.type === "merge" && (!form.targetId || form.targetId === form.departmentId)) e.target = "targetRequired";
  if ((form.type === "head_assign" || form.type === "employee_transfer" || form.type === "acting_assign") && !form.employeeId) e.employee = "employeeRequired";
  if (form.type === "employee_transfer" && !form.positionId) e.position = "positionRequired";
  if (form.type === "position_change") {
    if (!form.positionId && !form.title.trim()) e.title = "titleRequired";
    const n = Number(form.headcount);
    if (form.headcount.trim() === "" || !Number.isInteger(n) || n < 0) e.headcount = "headcountInvalid";
  }
  if (form.type === "acting_assign" && (!/^\d{4}-\d{2}-\d{2}$/.test(form.endDate) || form.endDate < form.date)) e.endDate = "endDateRequired";
  return e;
}

/** What org_apply_change receives for the form. */
export function orgChangePayload(form: OrgChangeForm, code?: string): Record<string, unknown> {
  switch (form.type) {
    case "new_unit":
      return { name: form.name.trim(), code: code ?? "", parent_id: form.parentId, default_warehouse_id: form.warehouseId };
    case "rename_move":
      return { department_id: form.departmentId, name: form.name.trim(), parent_id: form.parentId, default_warehouse_id: form.warehouseId };
    case "merge":
      return { department_id: form.departmentId, target_id: form.targetId };
    case "close":
      return { department_id: form.departmentId };
    case "head_assign":
      return { department_id: form.departmentId, employee_id: form.employeeId };
    case "employee_transfer":
      return { employee_id: form.employeeId, position_id: form.positionId };
    case "acting_assign":
      return { department_id: form.departmentId, employee_id: form.employeeId, end_date: form.endDate };
    case "position_change":
      return { department_id: form.departmentId, position_id: form.positionId, title: form.title.trim(), headcount: Number(form.headcount) };
    default:
      return {};
  }
}

/** One line of the preview or of the history: an i18n key under orgChart.lines and its values. */
export interface OrgLine {
  key: string;
  params?: Record<string, string | number>;
}

/** What will change automatically (the preview before saving). */
export function orgChangePreview(form: OrgChangeForm, name: (kind: "unit" | "employee" | "position", id: string | null) => string): OrgLine[] {
  const unit = name("unit", form.departmentId);
  const who = name("employee", form.employeeId);
  switch (form.type) {
    case "head_assign":
      return [{ key: "headTakesOver", params: { unit, who } }, { key: "headApprovals", params: { unit } }, { key: "headAccess", params: { unit } }];
    case "acting_assign":
      return [{ key: "actingFor", params: { unit, who } }];
    case "new_unit":
      return [{ key: "newUnit", params: { unit: form.name.trim() } }, { key: "newUnitHead" }];
    case "rename_move":
      return [{ key: "renamed", params: { unit, name: form.name.trim(), parent: name("unit", form.parentId) } }];
    case "merge":
      return [{ key: "merged", params: { unit, target: name("unit", form.targetId) } }];
    case "close":
      return [{ key: "closed", params: { unit } }];
    case "position_change":
      return [{ key: form.positionId ? "positionChanged" : "positionAdded", params: { unit, title: form.title.trim() || name("position", form.positionId), n: Number(form.headcount) || 0 } }];
    case "employee_transfer":
      return [{ key: "transferred", params: { who, position: name("position", form.positionId) } }];
    default:
      return [];
  }
}

/** The history line of a saved change. */
export function describeOrgChange(c: OrgChange, name: (kind: "unit" | "employee" | "position", id: string | null) => string): OrgLine {
  const p = c.payload;
  const result = rec(p.result);
  const unit = name("unit", c.department_id);
  switch (c.change_type) {
    case "initial":
      return { key: "initial", params: { n: Number(p.units) || 0 } };
    case "new_unit":
      return { key: "newUnit", params: { unit: str(p.name) ?? unit } };
    case "rename_move": {
      const before = rec(result.before);
      const after = rec(result.after);
      return { key: "renamedFrom", params: { from: str(before.name) ?? unit, unit: str(after.name) ?? unit, parent: name("unit", str(after.parent_id)) } };
    }
    case "merge":
      return { key: "merged", params: { unit, target: name("unit", str(p.target_id)) } };
    case "close":
      return { key: "closed", params: { unit } };
    case "head_assign":
      return { key: "headTakesOver", params: { unit, who: name("employee", str(p.employee_id)) } };
    case "acting_assign":
      return { key: "actingFor", params: { unit, who: name("employee", str(p.employee_id)) } };
    case "employee_transfer":
      return { key: "transferred", params: { who: name("employee", str(p.employee_id)), position: str(result.position_title) ?? name("position", str(p.position_id)) } };
    case "position_change": {
      const after = rec(result.after);
      const before = rec(result.before);
      return result.created === true
        ? { key: "positionAdded", params: { unit, title: str(after.title) ?? "", n: Number(after.headcount) || 0 } }
        : { key: "positionFromTo", params: { unit, title: str(after.title) ?? "", from: Number(before.headcount) || 0, n: Number(after.headcount) || 0 } };
    }
    default:
      return { key: "initial", params: { n: 0 } };
  }
}
