import { memo, useMemo, useState } from "react";
import { calculateCrisisMetrics } from "@medsupply/contracts";
import type { CrisisMetrics, CrisisScenario, CrisisSimulationResult, SupplyPlanResponse } from "@medsupply/contracts";
import { apiUrl } from "./api.js";
import { DecisionIntelligencePanel } from "./DecisionIntelligencePanel.js";
import { formatCost, formatUnits } from "./formatters.js";
import { ProcurementIntelligencePanel } from "./ProcurementIntelligencePanel.js";

const initialScenario: CrisisScenario = {
  demandIncreasePercent: 0,
  supplierDelayDays: 0,
  inventoryReductionPercent: 0,
  transportDisruption: "normal",
  closedFacilityId: null
};

const metricLabels: Array<{ key: keyof CrisisMetrics; label: string }> = [
  { key: "stockoutAlerts", label: "Stockout alerts" },
  { key: "atRiskMedicines", label: "At-risk medicines" },
  { key: "projectedShortageUnits", label: "Reorder-point gap units" },
  { key: "transferRecommendations", label: "Transfer recommendations" },
  { key: "emergencyProcurementUnits", label: "Emergency procurement units" }
];

function formatScenarioLabel(scenario: CrisisScenario, facilitiesById: ReadonlyMap<string, string>): string {
  const parts: string[] = [];
  if (scenario.demandIncreasePercent > 0) parts.push(`demand +${scenario.demandIncreasePercent}%`);
  if (scenario.supplierDelayDays > 0) parts.push(`supplier delay +${scenario.supplierDelayDays}d`);
  if (scenario.inventoryReductionPercent > 0) parts.push(`inventory -${scenario.inventoryReductionPercent}%`);
  if (scenario.transportDisruption === "delayed") parts.push("transport delayed (+3d)");
  if (scenario.transportDisruption === "blocked") parts.push("transport blocked");
  if (scenario.closedFacilityId) {
    const facilityName = facilitiesById.get(scenario.closedFacilityId) ?? scenario.closedFacilityId;
    parts.push(`${facilityName} closed`);
  }
  return parts.length > 0 ? parts.join(", ") : "baseline conditions";
}

export const CrisisSimulator = memo(function CrisisSimulator({ baselinePlan }: { baselinePlan: SupplyPlanResponse }) {
  const [scenario, setScenario] = useState<CrisisScenario>({ ...initialScenario });
  const [result, setResult] = useState<CrisisSimulationResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseline = useMemo(
    () => result?.baseline ?? calculateCrisisMetrics(baselinePlan),
    [result, baselinePlan]
  );
  const facilitiesById = useMemo(
    () => new Map(baselinePlan.facilities.map((facility) => [facility.id, facility.name])),
    [baselinePlan.facilities]
  );
  const scenarioLabel = useMemo(
    () => (result ? formatScenarioLabel(result.scenario, facilitiesById) : undefined),
    [result, facilitiesById]
  );

  async function runSimulation() {
    setRunning(true);
    setError(null);
    try {
      const modeQuery = baselinePlan.datasetMode === "competition" ? "?mode=competition" : "";
      const response = await fetch(apiUrl(`/api/v1/supply/crisis/simulate${modeQuery}`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(scenario)
      });
      const payload = await response.json() as CrisisSimulationResult | { error: string };
      if (!response.ok || !("simulatedPlan" in payload)) {
        throw new Error("error" in payload ? payload.error : "The simulation could not be completed.");
      }
      setResult(payload);
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : "Unable to run the crisis scenario.");
    } finally {
      setRunning(false);
    }
  }

  function resetScenario() {
    setScenario({ ...initialScenario });
    setResult(null);
    setError(null);
  }

  return (
    <section className="app-panel crisis-panel" id="crisis" aria-labelledby="crisis-heading" aria-busy={running}>
      <div className="app-panel-heading crisis-heading">
        <div><span className="app-kicker">ISOLATED IN-MEMORY SCENARIO</span><h2 id="crisis-heading">Crisis Simulator</h2><p>Stress-test the current supply network without changing its baseline.</p></div>
        <span className="crisis-live-label">SIMULATED ONLY</span>
      </div>

      <div className="crisis-controls">
        <label>Demand increase
          <select value={scenario.demandIncreasePercent} disabled={running} onChange={(event) => setScenario((current) => ({ ...current, demandIncreasePercent: Number(event.target.value) as CrisisScenario["demandIncreasePercent"] }))}>
            {[0, 20, 40, 60].map((value) => <option key={value} value={value}>{value}%</option>)}
          </select>
        </label>
        <label>Supplier delay
          <select value={scenario.supplierDelayDays} disabled={running} onChange={(event) => setScenario((current) => ({ ...current, supplierDelayDays: Number(event.target.value) as CrisisScenario["supplierDelayDays"] }))}>
            {[0, 1, 3, 5, 7].map((value) => <option key={value} value={value}>{value} days</option>)}
          </select>
        </label>
        <label>Inventory reduction
          <select value={scenario.inventoryReductionPercent} disabled={running} onChange={(event) => setScenario((current) => ({ ...current, inventoryReductionPercent: Number(event.target.value) as CrisisScenario["inventoryReductionPercent"] }))}>
            {[0, 20, 40, 60].map((value) => <option key={value} value={value}>{value}%</option>)}
          </select>
        </label>
        <label>Transport disruption
          <select value={scenario.transportDisruption} disabled={running} onChange={(event) => setScenario((current) => ({ ...current, transportDisruption: event.target.value as CrisisScenario["transportDisruption"] }))}>
            <option value="normal">Normal</option><option value="delayed">Delayed (+3 days)</option><option value="blocked">Blocked</option>
          </select>
        </label>
        <label>Facility disruption
          <select value={scenario.closedFacilityId ?? ""} disabled={running} onChange={(event) => setScenario((current) => ({ ...current, closedFacilityId: event.target.value || null }))}>
            <option value="">None</option>
            {baselinePlan.facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}
          </select>
        </label>
      </div>

      <div className="crisis-actions">
        <button type="button" className="crisis-run-button" disabled={running} onClick={runSimulation}>{running ? "Running simulation…" : "Run Simulation"}</button>
        <button type="button" className="crisis-reset-button" disabled={running} onClick={resetScenario}>Reset Scenario</button>
        <span className="crisis-safety-note">Baseline inventory and API data are never modified.</span>
      </div>
      {error && <p className="crisis-error" role="alert">{error}</p>}

      <div className="crisis-results" aria-live="polite">
        <div className="crisis-results-heading"><div><span className="app-kicker">BEFORE / AFTER</span><h3>Network impact</h3></div>{result && <span className="crisis-timestamp">Calculated {new Date(result.generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}</div>
        <div className="crisis-comparison">
          <div className="crisis-comparison-head"><span>Measure</span><span>Baseline</span><span>Simulated</span></div>
          {metricLabels.map(({ key, label }) => <div className="crisis-comparison-row" key={key}><span>{label}</span><strong>{formatUnits(baseline[key])}</strong><strong>{result ? formatUnits(result.simulated[key]) : "—"}</strong></div>)}
        </div>
        <p className="crisis-metric-note">Reorder-point gap is usable stock below the lead-time-plus-safety-stock target, before transfer netting. It is not a measure of unmet patient demand.</p>
        {result ? <>
          <div className="crisis-summary"><span className="crisis-summary-mark" aria-hidden="true">!</span><p>{result.summary}</p></div>
          <div className="crisis-output-grid">
            <div className="crisis-output-block"><h4>Highest-risk positions</h4>
              {result.topRisks.length === 0 ? <p className="crisis-empty">No positions were classified at risk in this scenario.</p> : result.topRisks.map((risk) => <article className="crisis-risk-row" key={risk.inventoryId}><div><strong>{risk.medicineName}</strong><span>{risk.facilityName} · risk score {risk.riskScore}</span></div><b>{risk.predictedDaysToStockout === null ? `${formatUnits(risk.shortageUnits)} short` : `${risk.predictedDaysToStockout.toFixed(1)}d`}</b><p>{risk.explanation}</p></article>)}
            </div>
            <div className="crisis-output-block"><h4>Emergency actions</h4>
              {result.simulatedPlan.transfers.slice(0, 5).map((transfer) => <article className="crisis-action-row" key={transfer.id}><strong>Transfer · {transfer.medicineName} · {formatUnits(transfer.units)} units</strong><span>{transfer.fromFacility} → {transfer.toFacility} · {transfer.routeDurationDays} transit days</span><p>{transfer.explanation}</p></article>)}
              {result.procurementIntelligence.slice(0, 5).map((item) => (
                <article className="crisis-action-row" key={`crisis-action-${item.inventoryId}`}>
                  <strong>
                    {item.status === "purchase" && item.selectedSupplier
                      ? `Procure · ${item.medicineName} · ${formatUnits(item.recommendedPurchaseUnits)} units (${item.selectedSupplier.supplierName})`
                      : item.status === "transfer-preferred"
                        ? `Transfer covered · ${item.medicineName} · ${formatUnits(item.safeTransferCoverageUnits)} transfer units`
                        : item.status === "confirmed-incoming"
                          ? `Confirmed inbound · ${item.medicineName} · ${formatUnits(item.confirmedIncomingUnits)} units`
                          : item.status === "no-eligible-supplier"
                            ? `Supplier blocked · ${item.medicineName} · ${formatUnits(item.requiredPurchaseUnits)} units gap`
                            : `No order needed · ${item.medicineName}`}
                  </strong>
                  <span>
                    {item.facilityName}
                    {item.selectedSupplier
                      ? ` · ${item.selectedSupplier.leadTimeDays}d lead (${item.selectedSupplier.deliveryRisk}) · ${formatCost(item.estimatedCost ?? 0)} sim. cost`
                      : item.fallbackSupplier
                        ? ` · contingency: ${item.fallbackSupplier.supplierName} (${formatUnits(item.fallbackSupplier.purchaseQuantity)} units)`
                        : ""}
                  </span>
                  <p>{item.explanation}</p>
                </article>
              ))}
              {result.simulatedPlan.transfers.length === 0 && result.procurementIntelligence.length === 0 && <p className="crisis-empty">No emergency transfers or procurement actions were calculated.</p>}
            </div>
          </div>
          <ProcurementIntelligencePanel
            key={`crisis-procurement-${result.generatedAt}`}
            decisions={result.procurementIntelligence}
            variant="crisis"
            scenarioLabel={scenarioLabel}
          />
          <DecisionIntelligencePanel
            decisions={result.decisionBriefs}
            variant="crisis"
            scenarioLabel={scenarioLabel}
          />
        </> : <p className="crisis-empty">Select scenario conditions and run the simulation to calculate the before-and-after impact.</p>}
      </div>
    </section>
  );
});
