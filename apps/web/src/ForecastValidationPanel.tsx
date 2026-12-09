import { memo, useMemo } from "react";
import type { ForecastValidationMetrics, ForecastValidationReport } from "@medsupply/contracts";
import { formatMetric, longDate } from "./formatters.js";

const methods: Array<{ id: ForecastValidationMetrics["method"]; label: string }> = [
  { id: "moving-average", label: "Moving average" },
  { id: "weighted-moving-average", label: "Recency-weighted average" },
  { id: "last-observation", label: "Last-observation baseline" }
];

function metricMap(metrics: ForecastValidationMetrics[]): Map<ForecastValidationMetrics["method"], ForecastValidationMetrics> {
  return new Map(metrics.map((item) => [item.method, item]));
}

function formatMae(metric: ForecastValidationMetrics | undefined): string {
  return metric?.maeUnits === null || metric?.maeUnits === undefined ? "N/A" : formatMetric(metric.maeUnits);
}

function formatWape(metric: ForecastValidationMetrics | undefined): string {
  return metric?.wapePercent === null || metric?.wapePercent === undefined ? "N/A" : `${formatMetric(metric.wapePercent)}%`;
}

export const ForecastValidationPanel = memo(function ForecastValidationPanel({ report }: { report: ForecastValidationReport }) {
  const overallByMethod = useMemo(() => metricMap(report.overall), [report.overall]);
  const medicineRows = useMemo(
    () => report.byMedicine.map((medicine) => ({ ...medicine, byMethod: metricMap(medicine.metrics) })),
    [report.byMedicine]
  );

  return (
    <section className="app-panel forecast-validation-panel" id="forecast-validation" aria-labelledby="forecast-validation-heading">
      <div className="app-panel-heading validation-panel-heading">
        <div><span className="app-kicker">SYNTHETIC DATA · CHRONOLOGICAL BACKTEST</span><h2 id="forecast-validation-heading">Forecast Validation</h2><p>Held-out evaluation of historical predictions. These scores are not future-forecast guarantees.</p></div>
        <span className="app-count-tag">{report.observationCount.toLocaleString()} test observations</span>
      </div>

      <div className="validation-period">
        <div><span>Method</span><strong>Rolling one-step, chronological</strong></div>
        <div><span>Training window</span><strong>{report.trainingDays} days · {report.trainingObservations.toLocaleString()} observations</strong></div>
        <div><span>Held-out period</span><strong>{report.heldOutDays} days · {longDate(report.evaluationStartDate)} to {longDate(report.evaluationEndDate)}</strong></div>
        <div><span>Source history</span><strong>{report.dataLabel} · {longDate(report.historyStartDate)} to {longDate(report.historyEndDate)}</strong></div>
      </div>

      <div className="validation-overall-heading"><span className="app-kicker">OVERALL · {report.observationCount.toLocaleString()} HELD-OUT FORECASTS</span><strong>MAE in units/day · WAPE by actual demand volume</strong></div>
      <div className="validation-method-grid">
        {methods.map((method) => {
          const metric = overallByMethod.get(method.id);
          return <article className="validation-method-card" key={method.id}><span>{method.label}</span><div><strong>{formatMae(metric)}</strong><small>MAE</small></div><div><strong>{formatWape(metric)}</strong><small>WAPE</small></div></article>;
        })}
      </div>

      <div className="validation-table-wrap">
        <table className="validation-table"><thead><tr><th scope="col">Medicine</th><th scope="col">Series / test n</th>{methods.map((method) => <th scope="col" key={method.id}>{method.label}<small>MAE / WAPE</small></th>)}</tr></thead>
          <tbody>{medicineRows.map((medicine) => <tr key={medicine.medicineId}><td><strong>{medicine.medicineName}</strong></td><td>{medicine.facilitySeries} / {medicine.observationCount}</td>{methods.map((method) => { const metric = medicine.byMethod.get(method.id); return <td key={method.id}>{formatMae(metric)} / {formatWape(metric)}</td>; })}</tr>)}</tbody>
        </table>
      </div>
      <p className="validation-method-note">At each held-out date, the moving averages use only earlier observations, including prior held-out actuals in this rolling-origin evaluation. The baseline predicts the last observed consumption. WAPE is N/A when total held-out actual demand is zero.</p>
    </section>
  );
});
