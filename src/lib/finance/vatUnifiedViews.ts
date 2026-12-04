/**
 * VAT-U3 (VAT_UNIFIED): the sales and purchases screens without the "official / unofficial" field. Removes
 * is_official from the fields, filters, group-bys, list columns and form tabs of a view definition, and shows
 * the VAT amount as a default list column instead. Pure: the screens pick this definition when the flag is on.
 */
import type { ViewDefinition, ViewRecord } from "../../views/types";

const OFFICIAL = "is_official";

export function withoutOfficialField<R extends ViewRecord>(def: ViewDefinition<R>, vatField: string): ViewDefinition<R> {
  const keep = (name: string) => name !== OFFICIAL;
  const columns = def.list.columns.filter(keep);
  return {
    ...def,
    fields: def.fields.filter((f) => keep(f.name)),
    filters: def.filters?.filter((f) => f.group !== "official"),
    groupBys: def.groupBys?.filter(keep),
    list: {
      ...def.list,
      columns: columns.includes(vatField) ? columns : [...columns, vatField],
      optional: def.list.optional?.filter((name) => keep(name) && name !== vatField),
    },
    form: { ...def.form, tabs: def.form.tabs?.map((tab) => ({ ...tab, fields: tab.fields.filter(keep) })) },
  };
}
