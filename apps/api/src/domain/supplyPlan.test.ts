import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { calculateCrisisMetrics } from "@medsupply/contracts";
import type { InventoryRecord } from "@medsupply/contracts";
import { app } from "../app.js";
import { generateCompetitionData, generateSyntheticData } from "../data/seed.js";
import { runCrisisSimulation } from "./crisisSimulator.js";
import { createDecisionBriefs } from "./decisionIntelligence.js";
import { backtestSeries, calculateForecastErrorMetrics, validateForecasts } from "./forecastValidation.js";
import { calculateBatchExpiryAssessments, createSupplyPlan } from "./supplyPlan.js";

const now = new Date("2026-03-01T12:00:00.000Z");

function competitionCase() {
  const data = generateSyntheticData(now);
  const plan = createSupplyPlan(data, now);
  const facilityA = plan.assessments.find((item) => item.facilityId === "facility-a" && item.medicineId === "medicine-x");
  const facilityB = plan.assessments.find((item) => item.facilityId === "facility-b" && item.medicineId === "medicine-x");
  return { data, plan, facilityA, facilityB };
}

function expiryTestRecord(batchId: string, quantity: number, daysToExpiry: number): InventoryRecord {
  const expiryDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + daysToExpiry * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return {
    id: `inventory-${batchId}`,
    medicineId: "medicine-x",
    medicineName: "Medicine X",
    facilityId: "facility-a",
    facilityName: "Facility A",
    onHandUnits: quantity,
    leadTimeDays: 7,
    safetyStockDays: 7,
    storageType: "ambient",
    packSize: 1,
    unitCost: 1,
    batches: [{ id: batchId, quantity, expiryDate }]
  };
}

test("generates 90 days for five facilities and twenty medicines", () => {
  const { data, plan } = competitionCase();
  assert.equal(data.facilities.length, 5);
  assert.equal(data.medicines.length, 20);
  assert.equal(data.inventory.length, 100);
  assert.equal(data.consumption.length, 9000);
  assert.equal(plan.historyDays, 90);
  assert.equal(plan.historyRecordCount, 9000);
});

test("competition dataset has the exact three facilities, medicines, and nine starting positions", () => {
  const data = generateCompetitionData(now);
  const expectedInventory = new Map([
    ["facility-a:medicine-x", 5], ["facility-a:medicine-y", 80], ["facility-a:medicine-z", 20],
    ["facility-b:medicine-x", 100], ["facility-b:medicine-y", 10], ["facility-b:medicine-z", 15],
    ["facility-c:medicine-x", 20], ["facility-c:medicine-y", 15], ["facility-c:medicine-z", 120]
  ]);

  assert.deepEqual(data.facilities.map((facility) => facility.name), ["Facility A", "Facility B", "Facility C"]);
  assert.deepEqual(data.medicines.map((medicine) => medicine.name), ["Medicine X", "Medicine Y", "Medicine Z"]);
  assert.equal(data.inventory.length, 9);
  assert.equal(data.consumption.length, 810);
  for (const [key, units] of expectedInventory) {
    const [facilityId, medicineId] = key.split(":");
    const record = data.inventory.find((item) => item.facilityId === facilityId && item.medicineId === medicineId);
    assert.equal(record?.onHandUnits, units, key);
    assert.equal(record?.batches.reduce((sum, batch) => sum + batch.quantity, 0), units, `${key} batch total`);
  }
});

test("competition dataset is deterministic and does not change standard mode data", () => {
  const standardData = generateSyntheticData(now);
  const standardSnapshot = structuredClone(standardData);
  const competitionData = generateCompetitionData(now);
  const repeatedCompetitionData = generateCompetitionData(now);
  const competitionSnapshot = structuredClone(competitionData);

  assert.deepEqual(repeatedCompetitionData, competitionData);
  assert.deepEqual(standardData, standardSnapshot);
  assert.equal(standardData.facilities.length, 5);
  assert.equal(standardData.medicines.length, 20);
  assert.equal(standardData.inventory.length, 100);
  assert.equal(standardData.consumption.length, 9000);

  competitionData.facilities[0].name = "Mutated test facility";
  competitionData.medicines[0].name = "Mutated test medicine";
  assert.deepEqual(generateSyntheticData(now), standardSnapshot);
  assert.deepEqual(generateCompetitionData(now), competitionSnapshot);
});

test("competition data runs through the actual planner for X, Y, and Z", () => {
  const data = generateCompetitionData(now);
  const plan = createSupplyPlan(data, now);
  const getAssessment = (facilityId: string, medicineId: string) =>
    plan.assessments.find((item) => item.facilityId === facilityId && item.medicineId === medicineId);
  const facilityAX = getAssessment("facility-a", "medicine-x");
  const facilityBX = getAssessment("facility-b", "medicine-x");
  const transfer = plan.transfers.find((item) =>
    item.medicineId === "medicine-x" && item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a"
  );

  assert.ok(facilityAX && facilityBX);
  assert.equal(plan.assessments.length, 9);
  assert.ok(facilityAX.stockoutRisk);
  assert.ok(facilityAX.predictedDaysToStockout !== null && facilityAX.predictedDaysToStockout >= 3.8 && facilityAX.predictedDaysToStockout <= 4.3);
  assert.ok(transfer);
  assert.ok(transfer.routeDurationDays < facilityAX.predictedDaysToStockout!);
  assert.ok(transfer.donorProjectedAfterTransferUnits > transfer.donorSafetyStockUnits);
  assert.ok(transfer.donorProjectedAfterTransferUnits > facilityBX.safetyStockUnits);
  assert.ok(transfer.batchAllocations.length > 0);
  for (const allocation of transfer.batchAllocations) {
    const batch = data.inventory.find((item) => item.id === "inventory-facility-b-medicine-x")?.batches.find((item) => item.id === allocation.batchId);
    assert.ok(batch);
    assert.ok(allocation.shelfLifeAtArrivalDays > 7);
    assert.equal(allocation.expiryDate, batch.expiryDate);
  }

  for (const medicineId of ["medicine-y", "medicine-z"]) {
    assert.equal(plan.assessments.filter((item) => item.medicineId === medicineId).length, 3);
    const purchases = plan.procurement.filter((item) => item.medicineId === medicineId);
    assert.ok(purchases.length > 0, `${medicineId} should have a calculated procurement requirement`);
    assert.ok(purchases.every((item) => item.units > 0 && item.rationale.length > 0));
  }
});

test("batch expiry risk distinguishes Low, Medium, High, and Critical and calculates expected use", () => {
  const cases = [
    { record: expiryTestRecord("low", 100, 100), demand: 2, days: 100, level: "low", consumed: 100, atRisk: 0 },
    { record: expiryTestRecord("medium", 100, 50), demand: 1.2, days: 50, level: "medium", consumed: 60, atRisk: 40 },
    { record: expiryTestRecord("high", 100, 20), demand: 1, days: 20, level: "high", consumed: 20, atRisk: 80 },
    { record: expiryTestRecord("critical", 40, -1), demand: 3, days: -1, level: "critical", consumed: 0, atRisk: 40 }
  ] as const;

  for (const item of cases) {
    const [assessment] = calculateBatchExpiryAssessments(item.record, item.demand, now);
    assert.equal(assessment.riskLevel, item.level);
    assert.equal(assessment.expectedConsumptionBeforeExpiry, item.consumed);
    assert.equal(assessment.unitsAtRisk, item.atRisk);
    assert.equal(assessment.daysRemaining, item.days);
  }
});

test("recipient expiry projection counts demand only after a transferred batch arrives", () => {
  const record = expiryTestRecord("incoming-lot", 100, 10);
  const immediate = calculateBatchExpiryAssessments(record, 2, now)[0];
  const afterFiveDays = calculateBatchExpiryAssessments(record, 2, now, new Map([["incoming-lot", 5]]))[0];

  assert.equal(immediate.expectedConsumptionBeforeExpiry, 20);
  assert.equal(afterFiveDays.expectedConsumptionBeforeExpiry, 10);
  assert.equal(afterFiveDays.unitsAtRisk, 90);
});

test("Competition Medicine X transfer reduces network expiry risk and is ranked by that reduction", () => {
  const data = generateCompetitionData(now);
  const plan = createSupplyPlan(data, now);
  const transfer = plan.transfers.find((item) =>
    item.medicineId === "medicine-x" && item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a"
  );
  assert.ok(transfer);
  assert.equal(plan.transferExpiryChecks.length, plan.transfers.length);

  const check = plan.transferExpiryChecks.find((item) => item.transferId === transfer.id);
  const opportunity = plan.expiryTransferOpportunities.find((item) => item.transferId === transfer.id);
  const sourceBatchRisk = plan.batchExpiryAssessments.find((item) => item.batchId === "batch-b-medicine-x-near-expiry");
  assert.ok(check && opportunity && sourceBatchRisk);
  assert.equal(sourceBatchRisk.currentQuantity, 40);
  assert.equal(sourceBatchRisk.daysRemaining, 16);
  assert.equal(sourceBatchRisk.expectedConsumptionBeforeExpiry, 31.72);
  assert.equal(sourceBatchRisk.unitsAtRisk, 9);
  assert.equal(sourceBatchRisk.riskLevel, "high");
  assert.equal(check.plannerTransferUnits, 17);
  assert.equal(check.expirySafeRecommendedUnits, 17);
  assert.equal(check.donorProjectedAfterTransferUnits, 79);
  assert.equal(check.recipientExpectedConsumptionBeforeExpiryUnits, 17);
  assert.ok(check.reducesNetworkExpiryRisk);
  assert.ok(check.expiryRiskReductionUnits > 0);
  assert.equal(check.networkExpiryRiskBeforeUnits - check.networkExpiryRiskAfterUnits, check.expiryRiskReductionUnits);
  assert.equal(opportunity.rank, 1);
  assert.equal(opportunity.units, 17);
  for (let index = 1; index < plan.expiryTransferOpportunities.length; index += 1) {
    assert.ok(plan.expiryTransferOpportunities[index - 1].expiryRiskReductionUnits >= plan.expiryTransferOpportunities[index].expiryRiskReductionUnits);
  }
});

test("plan API keeps Standard Mode as default and serves isolated Competition Demo Mode", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/supply/plan`;

  try {
    const standardResponse = await fetch(baseUrl);
    const competitionResponse = await fetch(`${baseUrl}?mode=competition`);
    const standardPlan = await standardResponse.json() as { datasetMode: string; facilities: unknown[]; assessments: Array<{ facilityId: string; medicineId: string; onHandUnits: number }>; decisionBriefs: unknown[] };
    const competitionPlan = await competitionResponse.json() as { datasetMode: string; facilities: unknown[]; medicines: unknown[]; assessments: Array<{ facilityId: string; medicineId: string; onHandUnits: number }>; decisionBriefs: unknown[] };

    assert.equal(standardResponse.status, 200);
    assert.equal(competitionResponse.status, 200);
    assert.equal(standardPlan.datasetMode, "standard");
    assert.equal(standardPlan.facilities.length, 5);
    assert.equal(standardPlan.assessments.length, 100);
    assert.ok(standardPlan.decisionBriefs.length > 0);
    assert.equal(competitionPlan.datasetMode, "competition");
    assert.equal(competitionPlan.facilities.length, 3);
    assert.equal(competitionPlan.medicines.length, 3);
    assert.equal(competitionPlan.assessments.length, 9);
    assert.equal(competitionPlan.assessments.find((item) => item.facilityId === "facility-a" && item.medicineId === "medicine-x")?.onHandUnits, 5);
    assert.equal(competitionPlan.assessments.find((item) => item.facilityId === "facility-b" && item.medicineId === "medicine-x")?.onHandUnits, 100);
    assert.equal(competitionPlan.assessments.find((item) => item.facilityId === "facility-c" && item.medicineId === "medicine-x")?.onHandUnits, 20);
    assert.ok(competitionPlan.decisionBriefs.length > 0);

    const crisisResponse = await fetch(`${baseUrl.replace("/plan", "/crisis/simulate")}?mode=competition`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(defaultCrisisScenario())
    });
    const crisisResult = await crisisResponse.json() as { simulatedPlan: { facilities: unknown[]; medicines: unknown[]; assessments: unknown[] }; baseline: object; simulated: object };
    assert.equal(crisisResponse.status, 200);
    assert.equal(crisisResult.simulatedPlan.facilities.length, 3);
    assert.equal(crisisResult.simulatedPlan.medicines.length, 3);
    assert.equal(crisisResult.simulatedPlan.assessments.length, 9);
    assert.deepEqual(crisisResult.baseline, crisisResult.simulated);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("every competition transfer arrives in time, preserves donor safety, and allocates eligible lots", () => {
  const data = generateCompetitionData(now);
  const plan = createSupplyPlan(data, now);
  const allocatedUnits = new Map<string, number>();

  assert.ok(plan.transfers.length > 0);
  for (const transfer of plan.transfers) {
    const source = data.inventory.find((item) => item.facilityId === transfer.fromFacilityId && item.medicineId === transfer.medicineId);
    const receiver = plan.assessments.find((item) => item.facilityId === transfer.toFacilityId && item.medicineId === transfer.medicineId);
    const route = data.routes.find((item) => item.fromFacilityId === transfer.fromFacilityId && item.toFacilityId === transfer.toFacilityId);
    assert.ok(source && receiver && route);
    assert.ok(transfer.routeDurationDays < (receiver.predictedDaysToStockout ?? -1));
    assert.ok(transfer.donorProjectedAfterTransferUnits >= transfer.donorSafetyStockUnits);
    assert.ok(transfer.units <= route.capacityUnits);

    for (const allocation of transfer.batchAllocations) {
      const batch: InventoryRecord["batches"][number] | undefined = source.batches.find((item) => item.id === allocation.batchId);
      assert.ok(batch);
      assert.equal(allocation.expiryDate, batch.expiryDate);
      assert.ok(allocation.shelfLifeAtArrivalDays > 7);
      const key = `${source.id}:${batch.id}`;
      allocatedUnits.set(key, (allocatedUnits.get(key) ?? 0) + allocation.units);
    }
  }

  for (const [key, units] of allocatedUnits) {
    const [inventoryId, batchId] = key.split(":");
    const batch = data.inventory.find((item) => item.id === inventoryId)?.batches.find((item) => item.id === batchId);
    assert.ok(batch);
    assert.ok(units <= batch.quantity);
  }
});

test("calculates moving and weighted averages from Medicine X observations", () => {
  const { facilityA } = competitionCase();
  assert.ok(facilityA);
  assert.equal(facilityA.movingAverageDailyDemand, 1.25);
  assert.ok(facilityA.weightedAverageDailyDemand > 1.2);
  assert.ok(facilityA.weightedAverageDailyDemand < 1.3);
  assert.equal(facilityA.forecastDailyDemand, facilityA.weightedAverageDailyDemand);
});

test("predicts Facility A stockout in about four days and proposes a safe B transfer", () => {
  const { plan, facilityA, facilityB } = competitionCase();
  assert.ok(facilityA);
  assert.ok(facilityB);
  assert.equal(facilityA.onHandUnits, 5);
  assert.ok(facilityA.predictedDaysToStockout !== null);
  assert.ok(facilityA.predictedDaysToStockout >= 3.8 && facilityA.predictedDaysToStockout <= 4.3);

  const proposal = plan.transfers.find((item) =>
    item.medicineId === "medicine-x" && item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a"
  );
  assert.ok(proposal);
  assert.ok(proposal.units >= 10);
  assert.ok(proposal.routeDurationDays < facilityA.predictedDaysToStockout);
  assert.ok(proposal.donorProjectedAfterTransferUnits > proposal.donorSafetyStockUnits);
  assert.ok(proposal.batchAllocations.some((batch) => batch.expiryDate <= "2026-03-31"));
  assert.match(proposal.explanation, /stock out in/);
  assert.ok(proposal.shortagePreventionScore > 0);
  assert.ok(proposal.feasibilityScore > 0);
  assert.ok(proposal.expiryPriorityScore > 0);
});

test("recalculates the stockout prediction when observed demand changes", () => {
  const data = generateSyntheticData(now);
  const original = createSupplyPlan(data, now);
  const changedData = {
    ...data,
    consumption: data.consumption.map((record) => record.facilityId === "facility-a" && record.medicineId === "medicine-x"
      ? { ...record, units: record.units * 2 }
      : record)
  };
  const changed = createSupplyPlan(changedData, now);
  const originalDays = original.assessments.find((item) => item.facilityId === "facility-a" && item.medicineId === "medicine-x")?.predictedDaysToStockout;
  const changedDays = changed.assessments.find((item) => item.facilityId === "facility-a" && item.medicineId === "medicine-x")?.predictedDaysToStockout;

  assert.ok(originalDays !== null && originalDays !== undefined);
  assert.ok(changedDays !== null && changedDays !== undefined);
  assert.ok(changedDays < originalDays);
});

test("rejects transfers on unavailable routes", () => {
  const data = generateSyntheticData(now);
  const constrainedData = {
    ...data,
    routes: data.routes.map((route) => route.toFacilityId === "facility-a"
      ? { ...route, available: false }
      : route)
  };
  const plan = createSupplyPlan(constrainedData, now);
  assert.equal(plan.transfers.some((item) => item.medicineId === "medicine-x" && item.toFacilityId === "facility-a"), false);
});

test("rejects a route without the medicine's storage compatibility", () => {
  const data = generateSyntheticData(now);
  const constrainedData = {
    ...data,
    routes: data.routes.map((route) => {
      if (route.fromFacilityId === "facility-b" && route.toFacilityId === "facility-a") {
        return { ...route, supportedStorageTypes: ["cold-chain" as const] };
      }
      if (route.toFacilityId === "facility-a") return { ...route, available: false };
      return route;
    })
  };
  const plan = createSupplyPlan(constrainedData, now);
  assert.equal(plan.transfers.some((item) => item.medicineId === "medicine-x" && item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a"), false);
});

test("does not transfer a batch that will expire before minimum arrival shelf life", () => {
  const data = generateSyntheticData(now);
  const inventory = data.inventory.map((record) => record.facilityId === "facility-b" && record.medicineId === "medicine-x"
    ? {
      ...record,
      onHandUnits: 40,
      batches: [{ id: "expired-on-arrival", quantity: 40, expiryDate: "2026-03-06" }]
    }
    : record);
  const plan = createSupplyPlan({ ...data, inventory }, now);
  assert.equal(plan.transfers.some((item) => item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a" && item.medicineId === "medicine-x"), false);
});

test("returns no fabricated stockout or transfer when history is empty", () => {
  const data = generateSyntheticData(now);
  const plan = createSupplyPlan({ ...data, consumption: [] }, now);
  const facilityA = plan.assessments.find((item) => item.facilityId === "facility-a" && item.medicineId === "medicine-x");

  assert.equal(facilityA?.forecastDailyDemand, 0);
  assert.equal(facilityA?.predictedDaysToStockout, null);
  assert.equal(plan.transfers.length, 0);
});

test("ranks proposed transfers by the combined prevention, feasibility, and expiry score", () => {
  const { data, plan } = competitionCase();
  assert.ok(plan.transfers.length > 0);
  assert.deepEqual(plan.transfers.map((item) => item.rank), plan.transfers.map((_, index) => index + 1));
  for (let index = 1; index < plan.transfers.length; index += 1) {
    assert.ok(plan.transfers[index - 1].rankScore >= plan.transfers[index].rankScore);
  }
  for (const transfer of plan.transfers) {
    const source = data.inventory.find((record) => record.facilityId === transfer.fromFacilityId && record.medicineId === transfer.medicineId);
    const route = data.routes.find((item) => item.fromFacilityId === transfer.fromFacilityId && item.toFacilityId === transfer.toFacilityId);
    assert.ok(source);
    assert.ok(route);
    assert.equal(transfer.units % source.packSize, 0);
    assert.ok(transfer.units <= route.capacityUnits);
  }
});

function defaultCrisisScenario() {
  return {
    demandIncreasePercent: 0 as const,
    supplierDelayDays: 0 as const,
    inventoryReductionPercent: 0 as const,
    transportDisruption: "normal" as const,
    closedFacilityId: null
  };
}

test("zero-disruption simulation exactly matches the baseline plan and metrics", () => {
  const data = generateSyntheticData(now);
  const originalData = structuredClone(data);
  const baselinePlan = createSupplyPlan(data, now);
  const result = runCrisisSimulation(data, defaultCrisisScenario(), now);

  assert.deepEqual(result.simulatedPlan, baselinePlan);
  assert.deepEqual(result.simulated, result.baseline);
  assert.deepEqual(result.baseline, calculateCrisisMetrics(baselinePlan));
  assert.equal(result.baseline.projectedShortageUnits, baselinePlan.assessments.reduce((sum, item) => sum + item.shortageUnits, 0));
  assert.deepEqual(data, originalData);
});

test("decision briefs explain stockout, expiry, redistribution, and procurement from planner facts", () => {
  const { plan } = competitionCase();
  const decisions = createDecisionBriefs(plan);
  const stockoutDecision = decisions.find((item) => item.kind === "stockout");
  const expiryDecision = decisions.find((item) => item.kind === "expiry");
  const redistributionDecision = decisions.find((item) => item.kind === "redistribution");
  const procurementDecision = decisions.find((item) => item.kind === "procurement");
  const transfer = plan.transfers[0];
  const purchase = plan.procurement[0];

  assert.ok(stockoutDecision && expiryDecision && redistributionDecision && procurementDecision);
  const stockoutAssessment = plan.assessments.find((item) => item.facilityName === stockoutDecision.facilityName && item.medicineName === stockoutDecision.medicineName);
  assert.ok(stockoutAssessment);
  assert.match(stockoutDecision.problem, new RegExp(stockoutAssessment.facilityName));
  assert.ok(stockoutDecision.evidence.some((item) => item.value.includes(`${stockoutAssessment.onHandUnits} units`)));
  assert.ok(stockoutDecision.evidence.some((item) => item.value.includes(`${stockoutAssessment.forecastDailyDemand.toFixed(2)} units/day`)));

  const expiryAssessment = plan.assessments.find((item) => item.facilityName === expiryDecision.facilityName && item.medicineName === expiryDecision.medicineName);
  assert.ok(expiryAssessment);
  assert.ok(expiryDecision.evidence.some((item) => item.value.includes(`${expiryAssessment.expiryRiskUnits} units`)));
  assert.ok(expiryDecision.evidence.some((item) => item.value.includes(expiryAssessment.nearestExpiryDate ?? "no future expiry")));

  assert.ok(transfer);
  assert.equal(redistributionDecision.medicineName, transfer.medicineName);
  assert.ok(redistributionDecision.recommendedAction.includes(`${transfer.units}`));
  assert.ok(redistributionDecision.expectedImpact.includes(`${transfer.shortagePreventionScore}%`));
  assert.ok(redistributionDecision.whyThisAction.includes(`${transfer.donorProjectedAfterTransferUnits}`));

  assert.ok(purchase);
  assert.equal(procurementDecision.medicineName, purchase.medicineName);
  assert.ok(procurementDecision.recommendedAction.includes(`${purchase.units}`));
  assert.ok(procurementDecision.whyThisAction.includes(purchase.rationale));
});

test("demand increases recalculate forecasts and preserve the original baseline data", () => {
  const data = generateSyntheticData(now);
  const originalData = structuredClone(data);
  const baselineForecast = createSupplyPlan(data, now).assessments
    .find((item) => item.facilityId === "facility-a" && item.medicineId === "medicine-x")?.forecastDailyDemand;
  const result = runCrisisSimulation(data, { ...defaultCrisisScenario(), demandIncreasePercent: 40 }, now);
  const simulatedForecast = result.simulatedPlan.assessments
    .find((item) => item.facilityId === "facility-a" && item.medicineId === "medicine-x")?.forecastDailyDemand;

  assert.ok(baselineForecast !== undefined && simulatedForecast !== undefined);
  assert.ok(simulatedForecast > baselineForecast);
  assert.equal(result.baseline.stockoutAlerts, createSupplyPlan(data, now).assessments.filter((item) => item.stockoutRisk).length);
  assert.deepEqual(data, originalData);
});

test("supplier delays raise reorder points and inventory reductions preserve lot totals", () => {
  const data = generateSyntheticData(now);
  const baseline = createSupplyPlan(data, now);
  const delayed = runCrisisSimulation(data, { ...defaultCrisisScenario(), supplierDelayDays: 5 }, now);
  const reduced = runCrisisSimulation(data, { ...defaultCrisisScenario(), inventoryReductionPercent: 40 }, now);
  const source = data.inventory.find((item) => item.facilityId === "facility-b" && item.medicineId === "medicine-x");
  const delayedRecord = delayed.simulatedPlan.assessments.find((item) => item.facilityId === "facility-b" && item.medicineId === "medicine-x");
  const baselineRecord = baseline.assessments.find((item) => item.facilityId === "facility-b" && item.medicineId === "medicine-x");
  const reducedRecord = reduced.simulatedPlan.assessments.find((item) => item.facilityId === "facility-b" && item.medicineId === "medicine-x");

  assert.ok(source && delayedRecord && baselineRecord && reducedRecord);
  assert.ok(delayedRecord.reorderPointUnits > baselineRecord.reorderPointUnits);
  assert.equal(reducedRecord.onHandUnits, Math.floor(source.onHandUnits * 0.6));
  assert.equal(source.onHandUnits, 100);
});

test("delayed routes lose feasibility and blocked transport removes all transfers", () => {
  const data = generateSyntheticData(now);
  const baseline = runCrisisSimulation(data, defaultCrisisScenario(), now);
  const delayed = runCrisisSimulation(data, { ...defaultCrisisScenario(), transportDisruption: "delayed" }, now);
  const blocked = runCrisisSimulation(data, { ...defaultCrisisScenario(), transportDisruption: "blocked" }, now);
  const baselineBToA = baseline.simulatedPlan.transfers.find((item) =>
    item.medicineId === "medicine-x" && item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a"
  );

  assert.ok(baselineBToA);
  assert.equal(baselineBToA.routeDurationDays, 2);
  assert.equal(delayed.simulatedPlan.transfers.some((item) =>
    item.medicineId === "medicine-x" && item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a"
  ), false);
  assert.equal(blocked.simulatedPlan.transfers.length, 0);
});

test("facility closure removes its stock, redistributes demand, and disables its routes without mutating baseline", () => {
  const data = generateSyntheticData(now);
  const originalData = structuredClone(data);
  const baselinePlan = createSupplyPlan(data, now);
  const result = runCrisisSimulation(data, { ...defaultCrisisScenario(), closedFacilityId: "facility-a" }, now);
  const closedInventory = result.simulatedPlan.assessments.filter((item) => item.facilityId === "facility-a");
  const baselineHistoryTotal = baselinePlan.assessments.reduce((sum, item) => sum + item.history.reduce((total, point) => total + point.units, 0), 0);
  const simulatedHistoryTotal = result.simulatedPlan.assessments.reduce((sum, item) => sum + item.history.reduce((total, point) => total + point.units, 0), 0);

  assert.ok(closedInventory.every((item) => item.onHandUnits === 0));
  assert.ok(closedInventory.every((item) => item.history.every((point) => point.units === 0)));
  assert.equal(result.simulatedPlan.transfers.some((item) => item.fromFacilityId === "facility-a" || item.toFacilityId === "facility-a"), false);
  assert.ok(Math.abs(simulatedHistoryTotal - baselineHistoryTotal) < 1e-8);
  assert.deepEqual(data, originalData);
});

test("forecast MAE and WAPE use held-out actual demand and handle zero totals safely", () => {
  const metrics = calculateForecastErrorMetrics("moving-average", [10, 20, 0], [8, 25, 5]);
  assert.equal(metrics.maeUnits, 4);
  assert.equal(metrics.wapePercent, 40);
  assert.equal(metrics.actualUnits, 30);
  assert.equal(metrics.observationCount, 3);

  const zeroDemand = calculateForecastErrorMetrics("weighted-moving-average", [0, 0], [2, 0]);
  assert.equal(zeroDemand.maeUnits, 1);
  assert.equal(zeroDemand.wapePercent, null);
  assert.equal(zeroDemand.actualUnits, 0);

  const noObservations = calculateForecastErrorMetrics("last-observation", [], []);
  assert.equal(noObservations.maeUnits, null);
  assert.equal(noObservations.wapePercent, null);
});

test("backtest sorts chronologically and does not leak held-out values into their own predictions", () => {
  const records = Array.from({ length: 10 }, (_, index) => ({
    facilityId: "facility-a",
    medicineId: "medicine-x",
    date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
    units: index + 1
  }));
  const shuffledRecords = [records[9], records[2], records[7], records[0], records[8], records[1], records[6], records[3], records[5], records[4]];
  const backtest = backtestSeries(shuffledRecords);

  assert.equal(backtest.trainingObservations, 8);
  assert.deepEqual(backtest.points.map((point) => point.date), [records[8].date, records[9].date]);
  assert.equal(backtest.points[0].trainingThroughDate, records[7].date);
  assert.ok(backtest.points.every((point) => point.trainingThroughDate !== null && point.trainingThroughDate < point.date));

  const changedFuture = records.map((record, index) => index >= 8 ? { ...record, units: record.units + 1000 } : record);
  const changedBacktest = backtestSeries(changedFuture);
  assert.equal(changedBacktest.points[0].movingAveragePrediction, backtest.points[0].movingAveragePrediction);
  assert.equal(changedBacktest.points[0].weightedMovingAveragePrediction, backtest.points[0].weightedMovingAveragePrediction);
  assert.equal(changedBacktest.points[0].lastObservationPrediction, backtest.points[0].lastObservationPrediction);
});

test("validation reports chronological held-out periods and counts for both modes", () => {
  const standard = generateSyntheticData(now);
  const competition = generateCompetitionData(now);
  const standardReport = validateForecasts(standard.consumption, standard.medicines);
  const competitionReport = validateForecasts(competition.consumption, competition.medicines);

  assert.equal(standardReport.evaluationMethod, "chronological-rolling-one-step");
  assert.equal(standardReport.dataLabel, "synthetic");
  assert.equal(standardReport.trainingDays, 72);
  assert.equal(standardReport.heldOutDays, 18);
  assert.equal(standardReport.trainingObservations, 7200);
  assert.equal(standardReport.observationCount, 1800);
  assert.equal(standardReport.byMedicine.length, 20);
  assert.ok(standardReport.byMedicine.every((item) => item.facilitySeries === 5 && item.observationCount === 90));
  assert.equal(competitionReport.byMedicine.length, 3);
  assert.equal(competitionReport.trainingObservations, 648);
  assert.equal(competitionReport.observationCount, 162);
  assert.ok(competitionReport.byMedicine.every((item) => item.facilitySeries === 3 && item.observationCount === 54));
  assert.deepEqual(standardReport.overall.map((item) => item.method), ["moving-average", "weighted-moving-average", "last-observation"]);
  assert.ok(standardReport.overall.every((item) => item.maeUnits !== null && item.wapePercent !== null));
});