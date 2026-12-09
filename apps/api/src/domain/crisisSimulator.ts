import type {
  CrisisMetrics,
  CrisisRisk,
  CrisisScenario,
  CrisisSimulationResult,
  InventoryRecord,
  SupplierCatalogOffer,
  SupplyPlan,
  SyntheticSupplyData
} from "@medsupply/contracts";
import { calculateCrisisMetrics } from "@medsupply/contracts";
import { generateSyntheticSupplierCatalog } from "../data/suppliers.js";
import { createDecisionBriefs } from "./decisionIntelligence.js";
import { createProcurementIntelligence } from "./procurementIntelligence.js";
import { createSupplyPlan } from "./supplyPlan.js";

const DELAYED_TRANSPORT_DAYS = 3;
const TOP_RISK_COUNT = 5;

function reduceBatches(record: InventoryRecord, reductionPercent: number): InventoryRecord["batches"] {
  if (reductionPercent === 0) return record.batches.map((batch) => ({ ...batch }));

  const totalBatchUnits = record.batches.reduce((sum, batch) => sum + batch.quantity, 0);
  const targetUnits = Math.floor(record.onHandUnits * (100 - reductionPercent) / 100);
  if (totalBatchUnits === 0 || targetUnits === 0) return [];

  const allocations = record.batches.map((batch, index) => {
    const exactUnits = batch.quantity / totalBatchUnits * targetUnits;
    return { index, batch: { ...batch }, units: Math.floor(exactUnits), remainder: exactUnits % 1 };
  });
  let unallocatedUnits = targetUnits - allocations.reduce((sum, item) => sum + item.units, 0);
  const remainderOrder = [...allocations].sort((left, right) => right.remainder - left.remainder);
  for (const allocation of remainderOrder) {
    if (unallocatedUnits <= 0) break;
    allocations[allocation.index].units += 1;
    unallocatedUnits -= 1;
  }

  return allocations
    .filter((allocation) => allocation.units > 0)
    .map((allocation) => ({ ...allocation.batch, quantity: allocation.units }));
}

function redistributeClosedFacilityDemand(
  consumption: SyntheticSupplyData["consumption"],
  closedFacilityId: string
): SyntheticSupplyData["consumption"] {
  const recipientsByDateMedicine = new Map<string, number[]>();
  const closedDemandByDateMedicine = new Map<string, number>();

  consumption.forEach((record, index) => {
    const key = `${record.date}:${record.medicineId}`;
    if (record.facilityId === closedFacilityId) {
      closedDemandByDateMedicine.set(key, (closedDemandByDateMedicine.get(key) ?? 0) + record.units);
      return;
    }
    const recipients = recipientsByDateMedicine.get(key) ?? [];
    recipients.push(index);
    recipientsByDateMedicine.set(key, recipients);
  });

  const addedDemand = new Array<number>(consumption.length).fill(0);
  for (const [key, closedUnits] of closedDemandByDateMedicine) {
    const recipients = recipientsByDateMedicine.get(key) ?? [];
    if (recipients.length === 0 || closedUnits === 0) continue;
    const observedUnits = recipients.reduce((sum, index) => sum + consumption[index].units, 0);
    for (const index of recipients) {
      const share = observedUnits > 0 ? consumption[index].units / observedUnits : 1 / recipients.length;
      addedDemand[index] += closedUnits * share;
    }
  }

  return consumption.map((record, index) => ({
    ...record,
    units: record.facilityId === closedFacilityId ? 0 : record.units + addedDemand[index]
  }));
}

function applyScenario(data: SyntheticSupplyData, scenario: CrisisScenario): SyntheticSupplyData {
  const demandMultiplier = 1 + scenario.demandIncreasePercent / 100;
  let consumption = scenario.demandIncreasePercent === 0
    ? data.consumption
    : data.consumption.map((record) => ({
        ...record,
        units: record.units * demandMultiplier
      }));

  const inventory = scenario.inventoryReductionPercent === 0
    && scenario.supplierDelayDays === 0
    && scenario.closedFacilityId === null
    ? data.inventory
    : data.inventory.map((record) => {
        const batches = reduceBatches(record, scenario.inventoryReductionPercent);
        const onHandUnits = scenario.inventoryReductionPercent === 0
          ? record.onHandUnits
          : batches.reduce((sum, batch) => sum + batch.quantity, 0);
        const closed = record.facilityId === scenario.closedFacilityId;
        return {
          ...record,
          leadTimeDays: record.leadTimeDays + scenario.supplierDelayDays,
          onHandUnits: closed ? 0 : onHandUnits,
          batches: closed ? [] : batches
        };
      });

  if (scenario.closedFacilityId) {
    consumption = redistributeClosedFacilityDemand(consumption, scenario.closedFacilityId);
  }

  const routes = scenario.transportDisruption === "normal" && scenario.closedFacilityId === null
    ? data.routes
    : data.routes.map((route) => ({
        ...route,
        durationDays: route.durationDays + (scenario.transportDisruption === "delayed" ? DELAYED_TRANSPORT_DAYS : 0),
        available: route.available
          && scenario.transportDisruption !== "blocked"
          && route.fromFacilityId !== scenario.closedFacilityId
          && route.toFacilityId !== scenario.closedFacilityId
      }));

  const confirmedIncomingTransfers = scenario.closedFacilityId === null
    ? (data.confirmedIncomingTransfers ?? [])
    : (data.confirmedIncomingTransfers ?? []).filter(
        (transfer) => transfer.facilityId !== scenario.closedFacilityId
      );

  return { ...data, inventory, consumption, routes, confirmedIncomingTransfers };
}

function topRisks(plan: SupplyPlan): CrisisRisk[] {
  return plan.assessments
    .filter((item) => item.stockoutRisk || item.shortageUnits > 0 || item.expiryRiskUnits > 0)
    .sort((left, right) => right.riskScore - left.riskScore
      || (left.predictedDaysToStockout ?? Infinity) - (right.predictedDaysToStockout ?? Infinity))
    .slice(0, TOP_RISK_COUNT)
    .map((item) => ({
      inventoryId: item.inventoryId,
      facilityName: item.facilityName,
      medicineName: item.medicineName,
      riskScore: item.riskScore,
      predictedDaysToStockout: item.predictedDaysToStockout,
      shortageUnits: item.shortageUnits,
      explanation: item.explanation
    }));
}

function scenarioDescription(scenario: CrisisScenario, data: SyntheticSupplyData): string {
  const changes: string[] = [];
  if (scenario.demandIncreasePercent > 0) changes.push(`demand +${scenario.demandIncreasePercent}%`);
  if (scenario.supplierDelayDays > 0) changes.push(`supplier delay +${scenario.supplierDelayDays} days`);
  if (scenario.inventoryReductionPercent > 0) changes.push(`inventory -${scenario.inventoryReductionPercent}%`);
  if (scenario.transportDisruption === "delayed") changes.push(`transport delayed by ${DELAYED_TRANSPORT_DAYS} days`);
  if (scenario.transportDisruption === "blocked") changes.push("transport routes blocked");
  if (scenario.closedFacilityId) {
    const closedName = data.facilities.find((facility) => facility.id === scenario.closedFacilityId)?.name ?? scenario.closedFacilityId;
    changes.push(`${closedName} closed and demand redistributed`);
  }
  return changes.length > 0 ? changes.join(", ") : "baseline conditions";
}

function isBaselineScenario(scenario: CrisisScenario): boolean {
  return scenario.demandIncreasePercent === 0
    && scenario.supplierDelayDays === 0
    && scenario.inventoryReductionPercent === 0
    && scenario.transportDisruption === "normal"
    && scenario.closedFacilityId === null;
}

export function runCrisisSimulation(
  baselineData: SyntheticSupplyData,
  scenario: CrisisScenario,
  now = new Date(),
  supplierCatalog?: SupplierCatalogOffer[],
  precomputedBaselinePlan?: SupplyPlan
): CrisisSimulationResult {
  const baselinePlan = precomputedBaselinePlan ?? createSupplyPlan(baselineData, now);
  const noDisruption = isBaselineScenario(scenario);
  const simulatedData = noDisruption ? baselineData : applyScenario(baselineData, scenario);
  const simulatedPlan = noDisruption
    ? (precomputedBaselinePlan ? { ...baselinePlan, generatedAt: now.toISOString() } : baselinePlan)
    : createSupplyPlan(simulatedData, now);
  const baseCatalog = supplierCatalog ?? generateSyntheticSupplierCatalog(baselineData.medicines);
  const crisisCatalog = scenario.supplierDelayDays === 0
    ? baseCatalog
    : baseCatalog.map((offer) => ({
        ...offer,
        leadTimeDays: offer.leadTimeDays + scenario.supplierDelayDays
      }));
  const crisisDescription = scenarioDescription(scenario, baselineData);
  const activeCrisisContext = crisisDescription === "baseline conditions" ? undefined : crisisDescription;
  const procurementIntelligence = createProcurementIntelligence(
    simulatedData,
    simulatedPlan,
    crisisCatalog,
    now,
    activeCrisisContext ? { crisisSummary: activeCrisisContext } : undefined
  );
  const decisionBriefs = createDecisionBriefs(simulatedPlan, {
    procurementIntelligence,
    ...(activeCrisisContext ? { crisisSummary: activeCrisisContext } : {})
  });
  const baseline = calculateCrisisMetrics(baselinePlan);
  const simulated = calculateCrisisMetrics(simulatedPlan);
  const risks = topRisks(simulatedPlan);
  const alertDifference = simulated.stockoutAlerts - baseline.stockoutAlerts;
  const alertChange = alertDifference === 0
    ? "unchanged"
    : `${Math.abs(alertDifference)} ${alertDifference > 0 ? "more" : "fewer"}`;
  const highestRisk = risks[0]
    ? ` Highest risk is ${risks[0].medicineName} at ${risks[0].facilityName}${risks[0].predictedDaysToStockout === null ? "" : `, projected to stock out in ${risks[0].predictedDaysToStockout} days`}.`
    : " No facility-medicine position is currently classified as at risk.";
  const summary = `Scenario applied: ${crisisDescription}. Stockout alerts: ${baseline.stockoutAlerts} baseline → ${simulated.stockoutAlerts} simulated (${alertChange}); ${simulated.atRiskMedicines} medicine(s) at risk, ${simulated.projectedShortageUnits} reorder-point gap units, ${simulated.transferRecommendations} feasible transfer(s), and ${simulated.emergencyProcurementUnits} emergency procurement units.${highestRisk}`;

  return {
    generatedAt: now.toISOString(),
    scenario,
    summary,
    baseline,
    simulated,
    simulatedPlan,
    topRisks: risks,
    procurementIntelligence,
    decisionBriefs
  };
}