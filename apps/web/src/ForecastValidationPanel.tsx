import type { ForecastValidationMetrics, ForecastValidationReport } from "@medsupply/contracts";

const methods: Array<{ id: ForecastValidationMetrics["method"]; label: string }> = [
  { id: "moving-average", label: "Moving average" },
  { id: "weighted-moving-average", label: "Recency-weighted average" },
  { id: "last-observation", label: "Last-observation baseline" }
];

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function metricFor(metrics: ForecastValidationMetrics[], method: ForecastValidationMetrics["method"]): ForecastValidationMetrics | undefined {
  return metrics.find((item) => item.method === method);
}

function formatMae(metric: ForecastValidationMetrics | undefined): string {
  return metric?.maeUnits === null || metric?.maeUnits === undefined ? "N/A" : numberFormat.format(metric.maeUnits);
}

function formatWape(metric: ForecastValidationMetrics | undefined): string {
  return metric?.wapePercent === null || metric?.wapePercent === undefined ? "N/A" : `${numberFormat.format(metric.wapePercent)}%`;
}

function formatDate(value: string | null): string {
  if (!value) return "N/A";
  return new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function ForecastValidationPanel({ report }: { report: ForecastValidationReport }) {
  return (
    <section className="app-panel forecast-validation-panel" id="forecast-validation" aria-labelledby="forecast-validation-heading">
      <div className="app-panel-heading validation-panel-heading">
        <div><span className="app-kicker">SYNTHETIC DATA · CHRONOLOGICAL BACKTEST</span><h2 id="forecast-validation-heading">Forecast Validation</h2><p>Held-out evaluation of historical predictions. These scores are not future-forecast guarantees.</p></div>
        <span className="app-count-tag">{report.observationCount.toLocaleString()} test observations</span>
      </div>

      <div className="validation-period">
        <div><span>Method</span><strong>Rolling one-step, chronological</strong></div>
        <div><span>Training window</span><strong>{report.trainingDays} days · {report.trainingObservations.toLocaleString()} observations</strong></div>
        <div><span>Held-out period</span><strong>{report.heldOutDays} days · {formatDate(report.evaluationStartDate)} to {formatDate(report.evaluationEndDate)}</strong></div>
        <div><span>Source history</span><strong>{report.dataLabel} · {formatDate(report.historyStartDate)} to {formatDate(report.historyEndDate)}</strong></div>
      </div>

      <div className="validation-overall-heading"><span className="app-kicker">OVERALL · {report.observationCount.toLocaleString()} HELD-OUT FORECASTS</span><strong>MAE in units/day · WAPE by actual demand volume</strong></div>
      <div className="validation-method-grid">
        {methods.map((method) => {
          const metric = metricFor(report.overall, method.id);
          return <article className="validation-method-card" key={method.id}><span>{method.label}</span><div><strong>{formatMae(metric)}</strong><small>MAE</small></div><div><strong>{formatWape(metric)}</strong><small>WAPE</small></div></article>;
        })}
      </div>

      <div className="validation-table-wrap">
        <table className="validation-table"><thead><tr><th>Medicine</th><th>Series / test n</th>{methods.map((method) => <th key={method.id}>{method.label}<small>MAE / WAPE</small></th>)}</tr></thead>
          <tbody>{report.byMedicine.map((medicine) => <tr key={medicine.medicineId}><td><strong>{medicine.medicineName}</strong></td><td>{medicine.facilitySeries} / {medicine.observationCount}</td>{methods.map((method) => { const metric = metricFor(medicine.metrics, method.id); return <td key={method.id}>{formatMae(metric)} / {formatWape(metric)}</td>; })}</tr>)}</tbody>
        </table>
      </div>
      <p className="validation-method-note">At each held-out date, the moving averages use only earlier observations, including prior held-out actuals in this rolling-origin evaluation. The baseline predicts the last observed consumption. WAPE is N/A when total held-out actual demand is zero.</p>
    </section>
  );
}
