"use client";

import React, { useMemo } from "react";
import {
  buildMetricLengths,
  buildMetricPieces,
  totalMetricMeters,
  type MetricReceiveMode,
} from "@/lib/polywood/metricReceive";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import { cutModeOf, fullUnitName, totalMeasure, type CutProduct } from "@/lib/pieces/cutProduct";
import { useI18n } from "@/i18n/I18nProvider";

export interface MetricIntakeValue {
  mode: MetricReceiveMode;
  fullBarCount: number;
  customLengths: string;
}

interface MetricStockIntakeFieldsProps {
  value: MetricIntakeValue;
  standardLengthM: number;
  /** PIECES_GENERAL: the product, for the name of a whole one and area sizes. */
  product?: CutProduct;
  disabled?: boolean;
  onChange: (value: MetricIntakeValue) => void;
  onTotalMetersChange?: (totalMeters: number) => void;
}

export default function MetricStockIntakeFields({
  value,
  standardLengthM,
  product,
  disabled = false,
  onChange,
  onTotalMetersChange,
}: MetricStockIntakeFieldsProps) {
  const { t } = useI18n();
  const named = usePiecesGeneral() ? product : undefined;
  const area = cutModeOf(named) === "area";

  const totalMeters = useMemo(() => {
    if (named) return totalMeasure(buildMetricPieces(value.mode, value.fullBarCount, value.customLengths, named));
    const lengths = buildMetricLengths(
      value.mode,
      value.fullBarCount,
      value.customLengths,
      standardLengthM
    );
    return totalMetricMeters(lengths);
  }, [value, standardLengthM, named]);

  React.useEffect(() => {
    onTotalMetersChange?.(totalMeters);
  }, [onTotalMetersChange, totalMeters]);

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
        {t("metricIntake.title")}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange({ ...value, mode: "full_bars" })}
          className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition ${
            value.mode === "full_bars"
              ? "bg-blue-600 text-white"
              : "border border-slate-200 bg-white text-slate-600 hover:bg-blue-50"
          }`}
        >
          {named ? t("pieces.whole", { unit: fullUnitName(named) }) : t("metricIntake.fullBars")}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange({ ...value, mode: "custom_pieces" })}
          className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition ${
            value.mode === "custom_pieces"
              ? "bg-blue-600 text-white"
              : "border border-slate-200 bg-white text-slate-600 hover:bg-blue-50"
          }`}
        >
          {t("metricIntake.customPieces")}
        </button>
      </div>

      {value.mode === "full_bars" ? (
        <label className="block text-[10px] font-semibold text-slate-600">
          {named ? t("pieces.wholeCount", { unit: fullUnitName(named), size: area ? `${named.base_length} × ${named.base_width} m` : `${standardLengthM} m` }) : t("metricIntake.fullBarCount", { length: standardLengthM.toFixed(1) })}
          <input
            type="number"
            min="0"
            step="1"
            disabled={disabled}
            value={value.fullBarCount > 0 ? String(value.fullBarCount) : ""}
            onChange={(e) => {
              const trimmed = e.target.value.trim();
              onChange({
                ...value,
                fullBarCount: trimmed === "" ? 0 : Math.max(0, Number(trimmed) || 0),
              });
            }}
            placeholder="0"
            className="mt-1 w-full rounded border border-slate-200 px-2 py-1 text-xs"
          />
        </label>
      ) : (
        <label className="block text-[10px] font-semibold text-slate-600">
          {named ? t(area ? "pieces.typeSizes" : "pieces.typeLengths") : t("metricIntake.customLengthsHint")}
          <input
            type="text"
            disabled={disabled}
            value={value.customLengths}
            onChange={(e) => onChange({ ...value, customLengths: e.target.value })}
            placeholder={area ? "2.44x1.22, 2x1" : "4.0, 4.0, 2.5, 1.5"}
            className="mt-1 w-full rounded border border-slate-200 px-2 py-1 text-xs font-mono"
          />
        </label>
      )}

      <p className="text-[10px] text-slate-500">
        {named ? t("pieces.total") : t("metricIntake.totalMeters")}:{" "}
        <span className="font-mono font-bold text-slate-800">{totalMeters.toFixed(2)} {area ? "m²" : "m"}</span>
      </p>
    </div>
  );
}
