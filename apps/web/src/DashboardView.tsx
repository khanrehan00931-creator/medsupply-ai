import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ExpiryTransferOpportunity, InventoryAssessment, SupplyPlanResponse } from "@medsupply/contracts";
import { apiUrl } from "./api.js";
import { CrisisSimulator } from "./CrisisSimulator.js";
import { DecisionIntelligencePanel } from "./DecisionIntelligencePanel.js";
import { ForecastValidationPanel } from "./ForecastValidationPanel.js";
import { formatCost, formatDays, formatExpiryDays, formatUnits, shortDate } from "./formatters.js";
import { ProcurementIntelligencePanel } from "./ProcurementIntelligencePanel.js";

type IconName = "grid" | "alert" | "expiry" | "chart" | "facility" | "transfer" | "procurement" | "refresh" | "plus" | "crisis";

const icons: Record<IconName, ReactNode> = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  alert: <><path d="M12 3 2.8 19a1.4 1.4 0 0 0 1.2 2h16a1.4 1.4 0 0 0 1.2-2L12 3Z" /><path d="M12 9v4m0 4h.01" /></>,
  expiry: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18m-12 4 2 2 4-4" /></>,
  chart: <><path d="M3 3v18h18" /><path d="m7 14 4-4 4 3 6-7" /><path d="M17 6h4v4" /></>,
  facility: <><path d="M3 21h18M5 21V7l7-4 7 4v14M9 10h.01M15 10h.01M9 14h.01M15 14h.01M10 21v-4h4v4" /></>,
  transfer: <><path d="M7 7h14m0 0-4-4m4 4-4 4M17 17H3m0 0 4-4m-4 4 4 4" /></>,
  procurement: <><path d="M3 3h2l2.2 11.1a2 2 0 0 0 2 1.6h8.5a2 2 0 0 0 1.9-1.4L21 8H6" /><circle cx="10" cy="20" r="1" /><circle cx="18" cy="20" r="1" /></>,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.6 9a7 7 0 0 1 11.7-2L20 12M4 12l2.7 5a7 7 0 0 0 11.7-2" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  crisis: <><path d="M3 12h4l2.2-6 4.1 12 2.2-6H21" /><path d="M12 3v2m0 14v2" /></>
};

const navItems: Array<{ label: string; icon: IconName; href: string }> = [
  { label: "Overview", icon: "grid", href: "#overview" },
  { label: "Stockout alerts", icon: "alert", href: "#stockouts" },
  { label: "Expiry watch", icon: "expiry", href: "#expiry" },
  { label: "Forecasts", icon: "chart", href: "#forecast" },
  { label: "Facilities", icon: "facility", href: "#facilities" },
  { label: "Redistribution", icon: "transfer", href: "#redistribution" },
  { label: "Procurement", icon: "procurement", href: "#procurement" },
  { label: "Crisis Simulator", icon: "crisis", href: "#crisis" }
];

const chart = { width: 760, height: 258, left: 58, right: 18, top: 20, bottom: 42 };
const expiryRiskPriority = { critical: 0, high: 1, medium: 2, low: 3 };
type DatasetMode = SupplyPlanResponse["datasetMode"];

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

function chartX(index: number, total: number): number {
  const plotWidth = chart.width - chart.left - chart.right;
  return chart.left + (index / Math.max(1, total - 1)) * plotWidth;
}

function chartY(value: number, maxValue: number): number {
  const plotHeight = chart.height - chart.top - chart.bottom;
  return chart.top + (1 - value / maxValue) * plotHeight;
}

function pointsFor(values: number[], maxValue: number, total: number, startIndex = 0): string {
  return values.map((value, index) => `${chartX(startIndex + index, total)},${chartY(value, maxValue)}`).join(" ");
}

export function DashboardView() {
  const [plan, setPlan] = useState<SupplyPlanResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedFacilityId, setSelectedFacilityId] = useState("facility-a");
  const [selectedMedicineId, setSelectedMedicineId] = useState("medicine-x");
  const [activeNav, setActiveNav] = useState("Overview");
  const [datasetMode, setDatasetMode] = useState<DatasetMode>("standard");
  const [crisisResetVersion, setCrisisResetVersion] = useState(0);

  useEffect(() => {
    let active = true;
    const query = datasetMode === "competition" ? "?mode=competition" : "";
    fetch(apiUrl(`/api/v1/supply/plan${query}`))
      .then((response) => {
        if (!response.ok) throw new Error("The supply plan could not be loaded.");
        return response.json() as Promise<SupplyPlanResponse>;
      })
      .then((data) => {
        if (!active) return;
        setPlan(data);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to connect to the API.");
      });
    return () => { active = false; };
  }, [datasetMode, refreshKey]);

  function selectDatasetMode(nextMode: DatasetMode) {
    if (nextMode === datasetMode) return;
    setDatasetMode(nextMode);
    setSelectedFacilityId("facility-a");
    setSelectedMedicineId("medicine-x");
    setCrisisResetVersion((version) => version + 1);
  }

  function resetCompetitionScenario() {
    setDatasetMode("competition");
    setSelectedFacilityId("facility-a");
    setSelectedMedicineId("medicine-x");
    setCrisisResetVersion((version) => version + 1);
    setRefreshKey((key) => key + 1);
  }

  const planDerived = useMemo(() => {
    if (!plan) return null;
    const stockoutAlerts = plan.assessments
      .filter((item) => item.stockoutRisk)
      .sort((left, right) => (left.predictedDaysToStockout ?? Infinity) - (right.predictedDaysToStockout ?? Infinity));
    const batchExpiryRows = [...plan.batchExpiryAssessments].sort((left, right) =>
      expiryRiskPriority[left.riskLevel] - expiryRiskPriority[right.riskLevel]
      || left.daysRemaining - right.daysRemaining
      || right.unitsAtRisk - left.unitsAtRisk
    );
    let atRiskBatchCount = 0;
    for (const batch of batchExpiryRows) {
      if (batch.unitsAtRisk > 0) atRiskBatchCount += 1;
    }

    const facilitiesById = new Map(plan.facilities.map((facility) => [facility.id, facility]));
    const medicinesById = new Map(plan.medicines.map((medicine) => [medicine.id, medicine]));
    const assessmentsByKey = new Map<string, InventoryAssessment>();
    const assessmentsByMedicine = new Map<string, InventoryAssessment[]>();
    let expiryUnits = 0;
    for (const item of plan.assessments) {
      assessmentsByKey.set(`${item.facilityId}:${item.medicineId}`, item);
      let list = assessmentsByMedicine.get(item.medicineId);
      if (!list) {
        list = [];
        assessmentsByMedicine.set(item.medicineId, list);
      }
      list.push(item);
      expiryUnits += item.expiryRiskUnits;
    }
    for (const list of assessmentsByMedicine.values()) {
      list.sort((left, right) => left.facilityName.localeCompare(right.facilityName));
    }

    const opportunityByBatchKey = new Map<string, ExpiryTransferOpportunity>();
    for (const opportunity of plan.expiryTransferOpportunities) {
      for (const allocation of opportunity.batchAllocations) {
        const key = `${opportunity.fromFacilityId}:${opportunity.medicineId}:${allocation.batchId}`;
        if (!opportunityByBatchKey.has(key)) opportunityByBatchKey.set(key, opportunity);
      }
    }

    const transferUnits = plan.transfers.reduce((sum, item) => sum + item.units, 0);
    const procurementSpend = plan.procurementIntelligence.reduce((sum, item) => sum + (item.estimatedCost ?? 0), 0);

    return {
      stockoutAlerts,
      batchExpiryRows,
      atRiskBatchCount,
      facilitiesById,
      medicinesById,
      assessmentsByKey,
      assessmentsByMedicine,
      opportunityByBatchKey,
      expiryUnits,
      transferUnits,
      procurementSpend
    };
  }, [plan]);

  const selectionDerived = useMemo(() => {
    if (!planDerived) return null;
    const selected = planDerived.assessmentsByKey.get(`${selectedFacilityId}:${selectedMedicineId}`);
    const selectedMedicine = planDerived.medicinesById.get(selectedMedicineId);
    const selectedMedicineAssessments = planDerived.assessmentsByMedicine.get(selectedMedicineId) ?? [];
    const medicineScale = selectedMedicineAssessments.reduce(
      (max, row) => Math.max(max, row.onHandUnits, row.reorderPointUnits),
      1
    );
    const history = selected?.history ?? [];
    const forecast = selected?.forecast ?? [];
    const timelineLength = Math.max(2, history.length + forecast.length);
    const chartMax = Math.max(1, ...history.map((point) => point.units), ...forecast.map((point) => point.units)) * 1.2;
    const historyPoints = pointsFor(history.map((point) => point.units), chartMax, timelineLength);
    const forecastValues = [...(history.length > 0 ? [history[history.length - 1].units] : []), ...forecast.map((point) => point.units)];
    const forecastPoints = pointsFor(forecastValues, chartMax, timelineLength, Math.max(0, history.length - 1));
    const stockoutMarkerIndex = selected?.predictedDaysToStockout !== null && selected?.predictedDaysToStockout !== undefined
      ? Math.max(0, Math.min(timelineLength - 1, history.length - 1 + selected.predictedDaysToStockout))
      : null;
    return {
      selected,
      selectedMedicine,
      selectedMedicineAssessments,
      medicineScale,
      history,
      forecast,
      timelineLength,
      chartMax,
      historyPoints,
      forecastPoints,
      stockoutMarkerIndex
    };
  }, [planDerived, selectedFacilityId, selectedMedicineId]);

  if (!plan || !planDerived || !selectionDerived || plan.datasetMode !== datasetMode) {
    return (
      <main className="app-loading">
        <div className="app-brand-mark"><Icon name="plus" size={21} /></div>
        <span className="app-kicker">MEDSUPPLY AI</span>
        <h1>Preparing network intelligence</h1>
        <p>{error ?? "Generating the latest simulated supply plan…"}</p>
        {error && (
          <button type="button" className="app-refresh-button" onClick={() => setRefreshKey((key) => key + 1)}>
            <Icon name="refresh" size={16} /><span>Retry</span>
          </button>
        )}
      </main>
    );
  }

  const {
    stockoutAlerts,
    batchExpiryRows,
    atRiskBatchCount,
    facilitiesById,
    opportunityByBatchKey,
    expiryUnits,
    transferUnits,
    procurementSpend
  } = planDerived;
  const {
    selected,
    selectedMedicine,
    selectedMedicineAssessments,
    medicineScale,
    history,
    timelineLength,
    chartMax,
    historyPoints,
    forecastPoints,
    stockoutMarkerIndex
  } = selectionDerived;

  return (
    <div className="app-frame">
      <a className="app-skip-link" href="#overview">Skip to main content</a>
      <aside className="app-sidebar" aria-label="Primary navigation">
        <a className="app-brand" href="#overview" onClick={() => setActiveNav("Overview")}>
          <span className="app-brand-mark"><Icon name="plus" size={20} /></span>
          <span>MedSupply <b>AI</b><small>SUPPLY INTELLIGENCE</small></span>
        </a>
        <div className="app-workspace"><span className="app-status-dot" /><span>DEMO NETWORK</span><b>LOCAL</b></div>
        <span className="app-nav-caption">WORKSPACE</span>
        <nav className="app-nav">
          {navItems.map((item) => (
            <a key={item.label} href={item.href} title={item.label} aria-current={activeNav === item.label ? "location" : undefined} className={activeNav === item.label ? "app-nav-link active" : "app-nav-link"} onClick={() => setActiveNav(item.label)}>
              <Icon name={item.icon} size={17} /><span>{item.label}</span>
            </a>
          ))}
        </nav>
        <div className="app-sidebar-bottom">
          <div className="app-data-card"><span className="app-data-icon"><Icon name="chart" size={16} /></span><div><strong>90-day baseline</strong><small>{formatUnits(plan.historyRecordCount)} observations</small></div></div>
          <div className="app-sidebar-foot"><span>MEDSUPPLY AI</span><span>DEMO ENVIRONMENT</span></div>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-header">
          <div className="app-mobile-brand"><span className="app-brand-mark"><Icon name="plus" size={18} /></span><span>MedSupply <b>AI</b></span></div>
          <div className="app-header-context"><span>Network operations</span><span className="app-header-divider">/</span><strong>Supply overview</strong></div>
          <div className="app-header-actions">
            <span className="app-mode-pill"><i /> {datasetMode === "competition" ? "Synthetic competition data" : "Standard synthetic data"}</span>
            <button type="button" className="app-refresh-button" title="Refresh the simulated supply plan" aria-label="Refresh supply plan" onClick={() => setRefreshKey((key) => key + 1)}><Icon name="refresh" size={16} /><span>Refresh</span></button>
            <span className="app-user-avatar" aria-label="Demo workspace">DW</span>
          </div>
        </header>

        <nav className="app-mobile-nav" aria-label="Dashboard sections">
          {navItems.map((item) => <a key={item.label} href={item.href} title={item.label} aria-current={activeNav === item.label ? "location" : undefined} className={activeNav === item.label ? "active" : ""} onClick={() => setActiveNav(item.label)}><Icon name={item.icon} size={17} /><span>{item.label}</span></a>)}
        </nav>

        <main className="app-content" id="overview" tabIndex={-1}>
          <div className="app-page-heading">
            <div><span className="app-kicker">NETWORK INTELLIGENCE / OVERVIEW</span><h1>Supply overview</h1><p>Predictive inventory signals and recommended actions across {plan.facilities.length} facilities.</p></div>
            <div className="app-updated"><span>LAST CALCULATED</span><strong>{new Date(plan.generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</strong><span>{plan.historyDays}-day consumption window</span></div>
          </div>

          {error && <div className="app-inline-error" role="status">Refresh failed: {error}. Showing the last successful plan.</div>}

          <div className="app-mode-bar">
            <div className="app-dataset-selector" role="group" aria-label="Supply dataset mode">
              <button type="button" className={datasetMode === "standard" ? "active" : ""} aria-pressed={datasetMode === "standard"} onClick={() => selectDatasetMode("standard")}>Standard Mode</button>
              <button type="button" className={datasetMode === "competition" ? "active" : ""} aria-pressed={datasetMode === "competition"} onClick={() => selectDatasetMode("competition")}>Competition Demo Mode</button>
            </div>
            <span className="app-mode-description">{datasetMode === "competition" ? "Deterministic synthetic challenge scenario · no real inventory" : "Five-facility synthetic network"}</span>
            {datasetMode === "competition" && <button type="button" className="app-reset-competition" onClick={resetCompetitionScenario}>Reset Competition Scenario</button>}
          </div>

          {datasetMode === "competition" && <section className="app-panel app-competition-panel" aria-labelledby="competition-inventory-heading">
            <div className="app-panel-heading"><div><span className="app-kicker">EXACT CHALLENGE STARTING INVENTORY · SYNTHETIC</span><h2 id="competition-inventory-heading">Competition inventory</h2></div><span className="app-count-tag">{plan.facilities.length} facilities · {plan.assessments.length} positions</span></div>
            <div className="app-table-scroll"><table className="app-facility-table app-competition-table"><thead><tr><th scope="col">Facility</th><th scope="col">Medicine</th><th scope="col">On hand</th><th scope="col">Forecast / day</th><th scope="col">Predicted stockout</th><th scope="col">Expiry exposure</th></tr></thead><tbody>
              {plan.assessments.map((item) => <tr key={item.inventoryId}><td><strong>{item.facilityName}</strong></td><td>{item.medicineName}</td><td><strong>{formatUnits(item.onHandUnits)} units</strong></td><td>{item.forecastDailyDemand.toFixed(2)} units</td><td className={item.stockoutRisk ? "text-critical" : ""}>{formatDays(item.predictedDaysToStockout)}</td><td>{formatUnits(item.expiryRiskUnits)} units{item.nearestExpiryDate ? ` · ${shortDate(item.nearestExpiryDate)}` : ""}</td></tr>)}
            </tbody></table></div>
            <div className="app-panel-foot">Synthetic daily consumption and lot expiry are generated deterministically for this mode. Values are planner outputs, not real patient or facility data.</div>
          </section>}

          <section className="app-stat-grid" aria-label="Network summary">
            <article className="app-stat-card"><div className="app-stat-top"><span>Stockout alerts</span><span className="app-stat-icon coral"><Icon name="alert" /></span></div><strong className="app-stat-value">{stockoutAlerts.length}<small> locations</small></strong><span className="app-stat-note">Forecast below supplier lead time</span></article>
            <article className="app-stat-card"><div className="app-stat-top"><span>Expiry exposure</span><span className="app-stat-icon gold"><Icon name="expiry" /></span></div><strong className="app-stat-value">{formatUnits(expiryUnits)}<small> units</small></strong><span className="app-stat-note">Expected unsold before expiry</span></article>
            <article className="app-stat-card"><div className="app-stat-top"><span>Transfer opportunity</span><span className="app-stat-icon teal"><Icon name="transfer" /></span></div><strong className="app-stat-value">{formatUnits(transferUnits)}<small> units</small></strong><span className="app-stat-note">{plan.transfers.length} route-feasible proposals</span></article>
            <article className="app-stat-card"><div className="app-stat-top"><span>Procurement estimate</span><span className="app-stat-icon blue"><Icon name="procurement" /></span></div><strong className="app-stat-value">{formatCost(procurementSpend)}<small> sim. cost</small></strong><span className="app-stat-note">Net of proposed redistribution</span></article>
          </section>

          <div className="app-dashboard-grid">
            <div className="app-primary-column">
              <section className="app-panel app-forecast-panel" id="forecast" aria-labelledby="forecast-heading">
                <div className="app-panel-heading app-forecast-heading"><div><span className="app-kicker">DEMAND SIGNAL / 28-DAY HISTORY + 14-DAY OUTLOOK</span><h2 id="forecast-heading">Consumption forecast</h2></div>
                  <div className="app-select-group"><label>Facility<select value={selectedFacilityId} onChange={(event) => setSelectedFacilityId(event.target.value)}>{plan.facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}</select></label><label>Medicine<select value={selectedMedicineId} onChange={(event) => setSelectedMedicineId(event.target.value)}>{plan.medicines.map((medicine) => <option key={medicine.id} value={medicine.id}>{medicine.name}</option>)}</select></label></div>
                </div>
                {selected ? <>
                  <div className="app-forecast-metrics"><div><strong>{selected.movingAverageDailyDemand.toFixed(2)}</strong><span>moving avg / day</span></div><div><strong>{selected.weightedAverageDailyDemand.toFixed(2)}</strong><span>weighted avg / day</span></div><div><strong>{formatDays(selected.predictedDaysToStockout)}</strong><span>predicted stockout</span></div><div><strong>{formatUnits(selected.reorderPointUnits)}</strong><span>reorder point</span></div></div>
                  <div className="app-chart-scroll"><svg className="app-forecast-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={`${selected.medicineName} observed consumption, weighted forecast and stockout outlook for ${selected.facilityName}`}>
                    {[0, 0.5, 1].map((fraction) => { const y = chart.top + fraction * (chart.height - chart.top - chart.bottom); const value = chartMax * (1 - fraction); return <g key={fraction}><line x1={chart.left} x2={chart.width - chart.right} y1={y} y2={y} className="app-chart-grid" /><text x={chart.left - 10} y={y + 3} textAnchor="end" className="app-chart-axis-label">{value.toFixed(1)}</text></g>; })}
                    <line x1={chart.left} x2={chart.left} y1={chart.top} y2={chart.height - chart.bottom} className="app-chart-axis" />
                    <line x1={chart.left} x2={chart.width - chart.right} y1={chart.height - chart.bottom} y2={chart.height - chart.bottom} className="app-chart-axis" />
                    <polyline points={historyPoints} fill="none" className="app-chart-history"><title>Observed daily consumption for the last 28 days</title></polyline>
                    <polyline points={forecastPoints} fill="none" className="app-chart-projection"><title>Weighted moving-average forecast for the next 14 days</title></polyline>
                    {history.map((point, index) => <circle key={point.date} cx={chartX(index, timelineLength)} cy={chartY(point.units, chartMax)} r="2.7" className="app-chart-history-dot"><title>{point.date}: {point.units} units observed</title></circle>)}
                    {stockoutMarkerIndex !== null && <g><line x1={chartX(stockoutMarkerIndex, timelineLength)} x2={chartX(stockoutMarkerIndex, timelineLength)} y1={chart.top} y2={chart.height - chart.bottom} className="app-chart-stockout" /><rect x={Math.min(chart.width - 126, chartX(stockoutMarkerIndex, timelineLength) + 6)} y={chart.top + 4} width="112" height="23" rx="5" className="app-stockout-label-bg" /><text x={Math.min(chart.width - 120, chartX(stockoutMarkerIndex, timelineLength) + 12)} y={chart.top + 19} className="app-stockout-label">STOCKOUT · {selected.predictedDaysToStockout?.toFixed(1)}D</text></g>}
                    <text x={chart.left} y={chart.height - 12} className="app-chart-axis-label">{shortDate(history[0]?.date ?? null)} · 28d ago</text>
                    <text x={chartX(Math.max(0, history.length - 1), timelineLength)} y={chart.height - 12} textAnchor="middle" className="app-chart-axis-label">Today</text>
                    <text x={chart.width - chart.right} y={chart.height - 12} textAnchor="end" className="app-chart-axis-label">+14d</text>
                    <text transform={`translate(14 ${chart.height / 2}) rotate(-90)`} textAnchor="middle" className="app-chart-axis-title">UNITS / DAY</text>
                  </svg></div>
                  <div className="app-chart-legend"><span><i className="legend-history" />Historical consumption</span><span><i className="legend-forecast" />Forecast demand</span><span><i className="legend-stockout" />Projected stockout</span></div>
                  <p className="app-forecast-explanation">{selected.explanation}</p>
                </> : <div className="app-empty">No consumption history exists for this selection.</div>}
              </section>

              <ForecastValidationPanel report={plan.forecastValidation} />

              <section className="app-panel" id="facilities" aria-labelledby="facility-heading">
                <div className="app-panel-heading"><div><span className="app-kicker">DISTRIBUTION NETWORK / {selectedMedicine?.category.toUpperCase()}</span><h2 id="facility-heading">Facility comparison</h2></div><span className="app-count-tag">{selectedMedicineAssessments.length} sites</span></div>
                <div className="app-table-scroll"><table className="app-facility-table"><thead><tr><th scope="col">Facility</th><th scope="col">Available stock / reorder point</th><th scope="col">Forecast</th><th scope="col">Stockout</th><th scope="col">Signal</th></tr></thead><tbody>
                  {selectedMedicineAssessments.map((item) => { const stockWidth = Math.min(100, item.onHandUnits / medicineScale * 100); const reorderWidth = Math.min(100, item.reorderPointUnits / medicineScale * 100); return <tr key={item.inventoryId} className={item.facilityId === selectedFacilityId ? "is-selected" : ""}><td><strong>{item.facilityName}</strong><small>{facilitiesById.get(item.facilityId)?.region}</small></td><td><div className="app-stock-bar"><span className={item.stockoutRisk ? "low-stock" : ""} style={{ width: `${stockWidth}%` }} /><i style={{ left: `${reorderWidth}%` }} /></div><small>{formatUnits(item.onHandUnits)} on hand <b>·</b> {formatUnits(item.reorderPointUnits)} reorder</small></td><td>{item.forecastDailyDemand.toFixed(2)}<small> units/day</small></td><td className={item.stockoutRisk ? "text-critical" : ""}>{formatDays(item.predictedDaysToStockout)}</td><td><span className={`app-status-tag ${item.transferableSurplusUnits > 0 ? "tag-surplus" : item.stockoutRisk ? "tag-risk" : "tag-stable"}`}>{item.transferableSurplusUnits > 0 ? "Donor" : item.stockoutRisk ? "Shortage" : "In range"}</span></td></tr>; })}
                </tbody></table></div>
                <div className="app-panel-foot">The marker on each bar is the calculated reorder point. Stock is forecast against the selected facility’s recent consumption.</div>
              </section>

              <section className="app-panel" id="expiry" aria-labelledby="expiry-heading">
                <div className="app-panel-heading"><div><span className="app-kicker">BATCH-LEVEL · FEFO DEMAND PROJECTION</span><h2 id="expiry-heading">Expiry Intelligence</h2></div><span className="app-count-tag">{atRiskBatchCount} at-risk · {batchExpiryRows.length} batches</span></div>
                {batchExpiryRows.length === 0 ? <div className="app-empty">No inventory batches are recorded in this plan.</div> : <div className="app-expiry-table-scroll"><table className="app-expiry-table"><thead><tr><th scope="col">Facility / medicine / batch</th><th scope="col">Quantity</th><th scope="col">Expiry / days left</th><th scope="col">Expected use</th><th scope="col">Units at risk</th><th scope="col">Risk</th><th scope="col">Recommended action / calculation</th></tr></thead><tbody>
                  {batchExpiryRows.map((batch) => {
                    const opportunity = opportunityByBatchKey.get(`${batch.facilityId}:${batch.medicineId}:${batch.batchId}`);
                    return <tr key={`${batch.inventoryId}:${batch.batchId}`}>
                      <td><strong>{batch.facilityName}</strong><small>{batch.medicineName}</small><small className="batch-id">{batch.batchId}</small></td>
                      <td>{formatUnits(batch.currentQuantity)} units</td>
                      <td>{shortDate(batch.expiryDate)}<small>{formatExpiryDays(batch.daysRemaining)}</small></td>
                      <td>{batch.expectedConsumptionBeforeExpiry.toFixed(2)}<small>of {formatUnits(batch.currentQuantity)} units</small></td>
                      <td><strong>{formatUnits(batch.unitsAtRisk)}</strong></td>
                      <td><span className={`expiry-risk-pill risk-${batch.riskLevel}`}>{batch.riskLevel.toUpperCase()}</span></td>
                      <td className="expiry-action-cell">{opportunity
                        ? <><strong>Review transfer {formatUnits(opportunity.units)} units to {opportunity.toFacility}</strong><small>Network expiry exposure {opportunity.networkExpiryRiskBeforeUnits} → {opportunity.networkExpiryRiskAfterUnits} units (−{opportunity.expiryRiskReductionUnits}).</small><small>{opportunity.explanation}</small></>
                        : batch.unitsAtRisk > 0
                          ? <><strong>Prioritize FEFO use; no safe expiry-reducing transfer found.</strong><small>{formatUnits(batch.unitsAtRisk)} units are projected to remain unused from this batch after forecast demand.</small></>
                          : <><strong>Continue normal FEFO rotation.</strong><small>Forecast demand is sufficient to consume this batch before its expiry.</small></>}
                      </td>
                    </tr>;
                  })}
                </tbody></table></div>}
                <div className="app-expiry-opportunities"><div className="expiry-opportunities-heading"><h3>Safe expiry-reducing transfer opportunities</h3><span>{plan.expiryTransferOpportunities.length} ranked</span></div>
                  {plan.expiryTransferOpportunities.length === 0 ? <p className="app-empty">No currently proposed transfer reduces total network expiry exposure.</p> : plan.expiryTransferOpportunities.map((opportunity) => <article className="expiry-opportunity" key={opportunity.transferId}><div className="expiry-opportunity-title"><strong>#{opportunity.rank} · {opportunity.medicineName}</strong><b>{formatUnits(opportunity.units)} units · {opportunity.expiryRiskReductionUnits} fewer at-risk units</b></div><p>{opportunity.fromFacility} → {opportunity.toFacility} · {opportunity.routeDurationDays} transit days · {opportunity.recipientExpectedConsumptionBeforeExpiryUnits.toFixed(2)} units expected to be consumed by recipient before expiry.</p><div className="expiry-opportunity-facts"><span>Network exposure: {opportunity.networkExpiryRiskBeforeUnits} → {opportunity.networkExpiryRiskAfterUnits} units</span><span>Donor after: {formatUnits(opportunity.donorProjectedAfterTransferUnits)} / {formatUnits(opportunity.donorSafetyStockUnits)} safety units</span></div><p className="expiry-opportunity-explanation">{opportunity.explanation}</p><div className="expiry-opportunity-lots">{opportunity.batchAllocations.map((allocation) => <span key={allocation.batchId}>{formatUnits(allocation.units)} from {allocation.batchId} · {shortDate(allocation.expiryDate)} expiry · {allocation.shelfLifeAtArrivalDays} days remaining on arrival</span>)}</div></article>)}
                </div>
                <div className="app-panel-foot">Estimates use each facility’s 28-day weighted demand forecast and FEFO consumption. Risk thresholds: critical ≤7 days, high ≤30 days or ≥50% at risk, medium ≤60 days or ≥20% at risk; expired lots are critical. Transfer reductions are standalone comparisons to the same baseline and are not additive. Synthetic estimates, not real hospital data.</div>
              </section>
            </div>

            <aside className="app-insight-column">
              <section className="app-panel" id="stockouts" aria-labelledby="stockout-heading">
                <div className="app-panel-heading"><div><span className="app-kicker">PRIORITIZED BY DAYS TO STOCKOUT</span><h2 id="stockout-heading">Stockout alerts</h2></div><span className="app-count-tag alert-tag">{stockoutAlerts.length}</span></div>
                {stockoutAlerts.length === 0 ? <div className="app-empty">No predicted stockouts within supplier lead time.</div> : <div className="app-alert-list">{stockoutAlerts.map((item) => { const severe = (item.predictedDaysToStockout ?? Infinity) <= 3; return <article className="app-alert-item" key={item.inventoryId}><span className={severe ? "app-alert-indicator severe" : "app-alert-indicator warning"}><Icon name="alert" size={15} /></span><div className="app-alert-copy"><div className="app-alert-title"><strong>{item.medicineName}</strong><span className={severe ? "severity severe-text" : "severity warning-text"}>{severe ? "URGENT" : "WATCH"}</span></div><span className="app-alert-facility">{item.facilityName} · {formatUnits(item.onHandUnits)} units remaining</span><p>{formatDays(item.predictedDaysToStockout)} · reorder point {formatUnits(item.reorderPointUnits)} units</p></div></article>; })}</div>}
              </section>

              <section className="app-panel" id="redistribution" aria-labelledby="redistribution-heading">
                <div className="app-panel-heading"><div><span className="app-kicker">SAFETY · ROUTE · EXPIRY SCORED</span><h2 id="redistribution-heading">Smart redistribution</h2></div><span className="app-count-tag">{plan.transfers.length}</span></div>
                {plan.transfers.length === 0 ? <div className="app-empty">No feasible redistribution proposals for this run.</div> : <div className="app-transfer-list">{plan.transfers.map((transfer) => <article className="app-transfer-card" key={transfer.id}><div className="app-transfer-top"><span className="app-rank">{String(transfer.rank).padStart(2, "0")}</span><div className="app-transfer-name"><strong>{transfer.medicineName}</strong><span>{formatUnits(transfer.units)} units · score {transfer.rankScore}</span></div><span className="app-transfer-score">{transfer.shortagePreventionScore}%</span></div><div className="app-route"><span>{transfer.fromFacility}</span><Icon name="transfer" size={15} /><span>{transfer.toFacility}</span></div><p className="app-recommendation-explanation">{transfer.explanation}</p><details className="app-proposal-details"><summary>Review transfer details</summary><div className="app-score-breakdown"><span>Feasibility <b>{transfer.feasibilityScore}</b></span><span>Expiry priority <b>{transfer.expiryPriorityScore}</b></span></div><div className="app-transfer-facts"><div><span>Transit / arrival</span><b>{transfer.routeDurationDays} days · {shortDate(transfer.arrivalDate)}</b></div><div><span>Donor after transfer</span><b>{formatUnits(transfer.donorProjectedAfterTransferUnits)} / {formatUnits(transfer.donorSafetyStockUnits)} safety units</b></div><div className="app-lot-detail"><span>Allocated lots</span>{transfer.batchAllocations.map((batch) => <b key={batch.batchId}>{formatUnits(batch.units)} units · {shortDate(batch.expiryDate)} expiry · {batch.shelfLifeAtArrivalDays} days after arrival</b>)}</div></div></details></article>)}</div>}
              </section>

              <ProcurementIntelligencePanel decisions={plan.procurementIntelligence} />
            </aside>
          </div>
          <DecisionIntelligencePanel decisions={plan.decisionBriefs} />
          <CrisisSimulator key={`${datasetMode}-${crisisResetVersion}`} baselinePlan={plan} />
          <footer className="app-footer"><span>MEDSUPPLY AI <b>·</b> LOCAL SIMULATION</span><span>Recommendations support review; facility staff retain approval authority.</span></footer>
        </main>
      </div>
    </div>
  );
}
