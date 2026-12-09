import assert from "node:assert/strict";
import test from "node:test";
import type {
  ConfirmedIncomingTransfer,
  ConsumptionRecord,
  CrisisScenario,
  InventoryBatch,
  InventoryRecord,
  MedicineProfile,
  SupplierCatalogOffer,
  SyntheticSupplyData,
  TransportRoute
} from "@medsupply/contracts";
import { generateCompetitionData, generateSyntheticData } from "../data/seed.js";
import { generateSyntheticSupplierCatalog } from "../data/suppliers.js";
import { runCrisisSimulation } from "./crisisSimulator.js";
import { createDecisionBriefs } from "./decisionIntelligence.js";
import { createProcurementIntelligence } from "./procurementIntelligence.js";
import { createSupplyPlan } from "./supplyPlan.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const FIXED_NOW = new Date("2026-12-08T12:00:00.000Z");

function isoDay(now: Date, offsetDays: number): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + offsetDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function buildConsumptionSeries(
  facilityId: string,
  medicineId: string,
  dailyUnits: number,
  now: Date,
  days = 30
): ConsumptionRecord[] {
  return Array.from({ length: days }, (_, index) => ({
    facilityId,
    medicineId,
    date: isoDay(now, index - (days - 1)),
    units: dailyUnits
  }));
}

function buildOffer(overrides: Partial<SupplierCatalogOffer> = {}): SupplierCatalogOffer {
  return {
    supplierId: "supplier-a",
    supplierName: "Alpha Medical",
    medicineId: "med-1",
    unitPrice: 1.0,
    leadTimeDays: 3,
    minimumOrderQuantity: 5,
    availableUnits: 500,
    reliabilityPercent: 95,
    shelfLifeDays: 180,
    ...overrides
  };
}

function buildScenarioData(options: {
  now?: Date;
  onHandUnits: number;
  dailyDemand: number;
  leadTimeDays?: number;
  safetyStockDays?: number;
  packSize?: number;
  batches?: InventoryBatch[];
  donorOnHandUnits?: number;
  donorDailyDemand?: number;
  donorBatches?: InventoryBatch[];
  routeDurationDays?: number;
  routeCapacityUnits?: number;
  confirmedIncomingTransfers?: ConfirmedIncomingTransfer[];
}): SyntheticSupplyData {
  const now = options.now ?? FIXED_NOW;
  const packSize = options.packSize ?? 1;
  const medicine: MedicineProfile = {
    id: "med-1",
    name: "Test Medicine",
    category: "Antibiotic",
    storageType: "ambient",
    packSize,
    unitCost: 1.0
  };
  const receiverBatches = options.batches ?? (options.onHandUnits > 0
    ? [{ id: "batch-rec-1", quantity: options.onHandUnits, expiryDate: isoDay(now, 180) }]
    : []);
  const receiver: InventoryRecord = {
    id: "inventory-facility-a-med-1",
    medicineId: "med-1",
    medicineName: "Test Medicine",
    facilityId: "facility-a",
    facilityName: "Facility A",
    onHandUnits: options.onHandUnits,
    leadTimeDays: options.leadTimeDays ?? 7,
    safetyStockDays: options.safetyStockDays ?? 5,
    storageType: "ambient",
    packSize,
    unitCost: 1.0,
    batches: receiverBatches
  };

  const facilities = [{ id: "facility-a", name: "Facility A", region: "North" }];
  const inventory = [receiver];
  const consumption = buildConsumptionSeries("facility-a", "med-1", options.dailyDemand, now);
  const routes: TransportRoute[] = [];

  if (options.donorOnHandUnits !== undefined) {
    facilities.push({ id: "facility-b", name: "Facility B", region: "North" });
    const donorBatches = options.donorBatches ?? [{
      id: "batch-donor-1",
      quantity: options.donorOnHandUnits,
      expiryDate: isoDay(now, 180)
    }];
    inventory.push({
      id: "inventory-facility-b-med-1",
      medicineId: "med-1",
      medicineName: "Test Medicine",
      facilityId: "facility-b",
      facilityName: "Facility B",
      onHandUnits: options.donorOnHandUnits,
      leadTimeDays: 7,
      safetyStockDays: options.safetyStockDays ?? 5,
      storageType: "ambient",
      packSize,
      unitCost: 1.0,
      batches: donorBatches
    });
    consumption.push(...buildConsumptionSeries("facility-b", "med-1", options.donorDailyDemand ?? 1, now));
    routes.push({
      id: "route-facility-b-facility-a",
      fromFacilityId: "facility-b",
      toFacilityId: "facility-a",
      durationDays: options.routeDurationDays ?? 2,
      capacityUnits: options.routeCapacityUnits ?? 100,
      supportedStorageTypes: ["ambient"],
      available: true
    });
  }

  return {
    facilities,
    medicines: [medicine],
    inventory,
    consumption,
    routes,
    confirmedIncomingTransfers: options.confirmedIncomingTransfers ?? []
  };
}

function competitionContext() {
  const data = generateCompetitionData(FIXED_NOW);
  const plan = createSupplyPlan(data, FIXED_NOW);
  const catalog = generateSyntheticSupplierCatalog(data.medicines);
  const items = createProcurementIntelligence(data, plan, catalog, FIXED_NOW);
  return { data, plan, catalog, items };
}

test("1. Competition Mode produces procurement intelligence for relevant positions", () => {
  const { plan, items } = competitionContext();

  assert.ok(items.length > 0);
  const expectedIds = new Set(
    plan.assessments
      .filter((assessment) =>
        assessment.stockoutRisk
        || assessment.shortageUnits > 0
        || plan.procurement.some((p) => p.medicineId === assessment.medicineId && p.facilityName === assessment.facilityName)
        || plan.transfers.some((t) => t.medicineId === assessment.medicineId && t.toFacilityId === assessment.facilityId)
      )
      .map((assessment) => assessment.inventoryId)
  );
  assert.deepEqual(new Set(items.map((item) => item.inventoryId)), expectedIds);
  for (const item of items) {
    assert.ok(item.currentUsableStockUnits >= 0);
    assert.ok(item.projectedPostTransferStockUnits >= 0);
    assert.ok(item.explanation.length > 0);
    assert.ok(item.fallback.length > 0);
  }
});

test("2. Competition Facility A Medicine X identifies its urgent shortage", () => {
  const { plan, items } = competitionContext();
  const assessment = plan.assessments.find(
    (item) => item.facilityId === "facility-a" && item.medicineId === "medicine-x"
  );
  const procurement = items.find((item) => item.inventoryId === "inventory-facility-a-medicine-x");

  assert.ok(assessment && procurement);
  assert.equal(assessment.stockoutRisk, true);
  assert.ok(assessment.predictedDaysToStockout !== null && assessment.predictedDaysToStockout < 5);
  assert.equal(procurement.currentUsableStockUnits, 5);
  assert.ok(procurement.reorderPointUnits > procurement.currentUsableStockUnits);
  assert.ok(["critical", "high"].includes(procurement.urgency));
});

test("3. Competition Facility B Medicine X supports the expected safe transfer", () => {
  const { plan, items } = competitionContext();
  const transfer = plan.transfers.find(
    (item) => item.medicineId === "medicine-x" && item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a"
  );
  const facilityAX = items.find((item) => item.inventoryId === "inventory-facility-a-medicine-x");

  assert.ok(transfer && facilityAX);
  assert.equal(transfer.units, 17);
  assert.equal(facilityAX.safeTransferCoverageUnits, 17);
  assert.equal(facilityAX.projectedPostTransferStockUnits, 22);
});

test("4. Donor safety stock remains protected during Competition Medicine X redistribution", () => {
  const { plan, items } = competitionContext();
  const facilityBXAssessment = plan.assessments.find(
    (item) => item.facilityId === "facility-b" && item.medicineId === "medicine-x"
  );
  const transfer = plan.transfers.find(
    (item) => item.medicineId === "medicine-x" && item.fromFacilityId === "facility-b" && item.toFacilityId === "facility-a"
  );
  const facilityBXProcurement = items.find((item) => item.inventoryId === "inventory-facility-b-medicine-x");

  assert.ok(facilityBXAssessment && transfer);
  assert.ok(transfer.donorProjectedAfterTransferUnits >= transfer.donorSafetyStockUnits);
  assert.ok(transfer.donorProjectedAfterTransferUnits >= facilityBXAssessment.safetyStockUnits);
  assert.equal(facilityBXProcurement, undefined);
});

test("5. Transfer-preferred status is returned when a safe transfer covers the immediate requirement", () => {
  const { items } = competitionContext();
  const facilityAX = items.find((item) => item.inventoryId === "inventory-facility-a-medicine-x");

  assert.ok(facilityAX);
  assert.equal(facilityAX.status, "transfer-preferred");
  assert.equal(facilityAX.recommendedPurchaseUnits, 0);
  assert.equal(facilityAX.selectedSupplier, null);
  assert.equal(facilityAX.estimatedCost, null);
  assert.ok(facilityAX.fallbackSupplier !== null && facilityAX.fallbackSupplier.eligible);
  assert.match(facilityAX.explanation, /Conditional contingency quote/i);
  assert.match(facilityAX.fallback, /conditional fallback quote/i);
});

test("6. Supplier ranking respects delivery suitability, reliability, and price", () => {
  const data = buildScenarioData({ onHandUnits: 20, dailyDemand: 4, leadTimeDays: 7, safetyStockDays: 5 });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "late-cheap", supplierName: "Late Cheap", leadTimeDays: 6, unitPrice: 0.5, reliabilityPercent: 99, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "slow-mid", supplierName: "Slow Mid", leadTimeDays: 4, unitPrice: 0.9, reliabilityPercent: 80, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "fast-reliable", supplierName: "Fast Reliable", leadTimeDays: 2, unitPrice: 1.2, reliabilityPercent: 98, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision && decision.selectedSupplier);
  assert.equal(decision.status, "purchase");
  assert.equal(decision.selectedSupplier.supplierId, "fast-reliable");

  const ranked = decision.supplierOptions.filter((option) => option.eligible);
  assert.deepEqual(ranked.map((option) => option.supplierId), ["fast-reliable", "slow-mid", "late-cheap"]);
  assert.equal(ranked[0].arrivesBeforeStockout, true);
  assert.equal(ranked[2].arrivesBeforeStockout, false);
  assert.ok(ranked[0].rankScore > ranked[1].rankScore);

  const sameLeadOffers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "lower-score", supplierName: "Lower Score", leadTimeDays: 2, unitPrice: 1.5, reliabilityPercent: 82, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "better-value", supplierName: "Better Value", leadTimeDays: 2, unitPrice: 0.9, reliabilityPercent: 96, minimumOrderQuantity: 5 })
  ];
  const [tieDecision] = createProcurementIntelligence(data, plan, sameLeadOffers, FIXED_NOW);
  assert.equal(tieDecision?.selectedSupplier?.supplierId, "better-value");
});

test("7. Supplier-specific lead-time adjustments are calculated correctly", () => {
  const data = buildScenarioData({ onHandUnits: 20, dailyDemand: 4, leadTimeDays: 7, safetyStockDays: 5 });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Supplier", leadTimeDays: 3, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "slow", supplierName: "Slow Supplier", leadTimeDays: 10, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  assert.equal(decision.requiredPurchaseUnits, 28);
  assert.equal(decision.supplierOptions.find((option) => option.supplierId === "fast")?.purchaseQuantity, 12);
  assert.equal(decision.supplierOptions.find((option) => option.supplierId === "slow")?.purchaseQuantity, 40);
});

test("8. Supplier availability constraints reject insufficient offers", () => {
  const data = buildScenarioData({ onHandUnits: 20, dailyDemand: 4, leadTimeDays: 7, safetyStockDays: 5 });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "short-stock", supplierName: "Short Stock", leadTimeDays: 2, availableUnits: 5, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "stocked", supplierName: "Stocked Supplier", leadTimeDays: 3, availableUnits: 100, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  const rejected = decision.supplierOptions.find((option) => option.supplierId === "short-stock");
  assert.equal(rejected?.eligible, false);
  assert.equal(rejected?.rank, null);
  assert.match(rejected?.exclusionReason ?? "", /available/i);
  assert.equal(decision.selectedSupplier?.supplierId, "stocked");
});

test("9. MOQ prevents ordering more than the calculated need", () => {
  const data = buildScenarioData({ onHandUnits: 20, dailyDemand: 4, leadTimeDays: 7, safetyStockDays: 5 });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "high-moq", supplierName: "High MOQ", leadTimeDays: 3, minimumOrderQuantity: 25 }),
    buildOffer({ supplierId: "fit-moq", supplierName: "Fit MOQ", leadTimeDays: 4, minimumOrderQuantity: 10 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  const highMoq = decision.supplierOptions.find((option) => option.supplierId === "high-moq");
  assert.equal(highMoq?.eligible, false);
  assert.equal(highMoq?.purchaseQuantity, 12);
  assert.match(highMoq?.exclusionReason ?? "", /MOQ/i);
  assert.equal(decision.selectedSupplier?.supplierId, "fit-moq");
  assert.equal(decision.recommendedPurchaseUnits, 16);
});

test("10. No eligible supplier produces a useful explanation and fallback", () => {
  const data = buildScenarioData({ onHandUnits: 20, dailyDemand: 4, leadTimeDays: 7, safetyStockDays: 5 });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "high-moq", supplierName: "High MOQ", leadTimeDays: 3, minimumOrderQuantity: 50 }),
    buildOffer({ supplierId: "low-stock", supplierName: "Low Stock", leadTimeDays: 4, minimumOrderQuantity: 5, availableUnits: 4 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  assert.equal(decision.status, "no-eligible-supplier");
  assert.equal(decision.selectedSupplier, null);
  assert.equal(decision.recommendedPurchaseUnits, 0);
  assert.equal(decision.estimatedCost, null);
  assert.ok(decision.supplierOptions.every((option) => !option.eligible && option.exclusionReason));
  assert.match(decision.explanation, /No supplier offer satisfies/i);
  assert.match(decision.fallback, /Do not inflate the order to satisfy MOQ/i);
});

test("11. A transfer-success scenario does not create duplicate purchasing", () => {
  const data = buildScenarioData({
    onHandUnits: 10,
    dailyDemand: 4,
    leadTimeDays: 10,
    safetyStockDays: 5,
    donorOnHandUnits: 120,
    donorDailyDemand: 1,
    routeDurationDays: 1,
    routeCapacityUnits: 40
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Supplier", leadTimeDays: 3, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW)
    .filter((item) => item.facilityId === "facility-a");
  assert.ok(decision);
  assert.equal(decision.status, "transfer-preferred");
  assert.equal(decision.safeTransferCoverageUnits, 40);
  assert.equal(decision.recommendedPurchaseUnits, 0);
  assert.equal(decision.selectedSupplier, null);
  assert.equal(decision.estimatedCost, null);
});

test("12. A transfer-failure scenario calculates an independent contingency quote even when planner procurement exists", () => {
  const data = buildScenarioData({
    onHandUnits: 10,
    dailyDemand: 4,
    leadTimeDays: 10,
    safetyStockDays: 5,
    donorOnHandUnits: 120,
    donorDailyDemand: 1,
    routeDurationDays: 1,
    routeCapacityUnits: 40
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Supplier", leadTimeDays: 3, minimumOrderQuantity: 5, shelfLifeDays: 60 }),
    buildOffer({ supplierId: "medium", supplierName: "Medium Supplier", leadTimeDays: 8, minimumOrderQuantity: 5, shelfLifeDays: 60 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW)
    .filter((item) => item.facilityId === "facility-a");
  assert.ok(decision && decision.fallbackSupplier);
  assert.equal(decision.requiredPurchaseUnits, 10);
  assert.equal(decision.fallbackSupplier.supplierId, "fast");
  assert.equal(decision.fallbackSupplier.purchaseQuantity, 22);
});

test("12b. Transfer-failure expiry check excludes the failed inbound transfer from the contingency position", () => {
  const data = buildScenarioData({
    onHandUnits: 10,
    dailyDemand: 4,
    leadTimeDays: 10,
    safetyStockDays: 5,
    donorOnHandUnits: 120,
    donorDailyDemand: 1,
    donorBatches: [
      { id: "donor-near", quantity: 40, expiryDate: isoDay(FIXED_NOW, 14) },
      { id: "donor-long", quantity: 80, expiryDate: isoDay(FIXED_NOW, 180) }
    ],
    routeDurationDays: 1,
    routeCapacityUnits: 40
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers = [
    buildOffer({ supplierId: "short-life", supplierName: "Short Shelf", leadTimeDays: 2, minimumOrderQuantity: 5, shelfLifeDays: 10 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW)
    .filter((item) => item.facilityId === "facility-a");
  assert.ok(decision && decision.fallbackSupplier);
  assert.equal(decision.status, "transfer-preferred");
  assert.equal(decision.fallbackSupplier.purchaseQuantity, 18);
  assert.equal(decision.fallbackSupplier.expiryUnitsAtRisk, 0);
});

test("13. Partial transfer coexists with a normal purchase recommendation and a conditional fallback quote", () => {
  // 16 on hand, 4/day (stockout=4d), facility lead=7, safety=6 -> ROP=52.
  // Transfer=15 -> projected post-transfer=31, planner residual=21.
  // Fast (3d, on-time): supplier ROP=36 -> net=5, fallback=20. Standard (5d, late): supplier ROP=44 -> net=13, fallback=28.
  const data = buildScenarioData({
    onHandUnits: 16,
    dailyDemand: 4,
    leadTimeDays: 7,
    safetyStockDays: 6,
    donorOnHandUnits: 120,
    donorDailyDemand: 1,
    routeDurationDays: 1,
    routeCapacityUnits: 15
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Supplier", leadTimeDays: 3, unitPrice: 1.5, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "standard", supplierName: "Standard Supplier", leadTimeDays: 5, unitPrice: 1.0, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW)
    .filter((item) => item.facilityId === "facility-a");
  assert.ok(decision && decision.selectedSupplier && decision.fallbackSupplier);
  assert.equal(decision.status, "purchase");
  assert.equal(decision.currentUsableStockUnits, 16);
  assert.equal(decision.safeTransferCoverageUnits, 15);
  assert.equal(decision.projectedPostTransferStockUnits, 31);
  assert.equal(decision.requiredPurchaseUnits, 21);
  assert.equal(decision.selectedSupplier.supplierId, "fast");
  assert.equal(decision.selectedSupplier.purchaseQuantity, 5);
  assert.equal(decision.fallbackSupplier.supplierId, "fast");
  assert.equal(decision.fallbackSupplier.purchaseQuantity, 20);
  assert.match(decision.explanation, /conditional contingency quote/i);
});

test("14. Contingency purchase quantities are never added to normal purchase quantities", () => {
  const data = buildScenarioData({
    onHandUnits: 16,
    dailyDemand: 4,
    leadTimeDays: 7,
    safetyStockDays: 6,
    donorOnHandUnits: 120,
    donorDailyDemand: 1,
    routeDurationDays: 1,
    routeCapacityUnits: 15
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Supplier", leadTimeDays: 3, unitPrice: 1.5, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW)
    .filter((item) => item.facilityId === "facility-a");
  assert.ok(decision && decision.selectedSupplier && decision.fallbackSupplier);
  assert.equal(decision.recommendedPurchaseUnits, decision.selectedSupplier.purchaseQuantity);
  assert.equal(decision.estimatedCost, decision.selectedSupplier.estimatedCost);
  assert.notEqual(
    decision.recommendedPurchaseUnits,
    decision.selectedSupplier.purchaseQuantity + decision.fallbackSupplier.purchaseQuantity
  );
});

test("15. Confirmed incoming quantities are calculated independently of supplier selection", () => {
  const data = buildScenarioData({
    onHandUnits: 20,
    dailyDemand: 4,
    leadTimeDays: 7,
    safetyStockDays: 5,
    confirmedIncomingTransfers: [{
      id: "confirmed-1",
      facilityId: "facility-a",
      medicineId: "med-1",
      expectedArrivalDate: isoDay(FIXED_NOW, 2),
      batches: [{ id: "inc-1", quantity: 10, expiryDate: isoDay(FIXED_NOW, 180) }]
    }]
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers = [
    buildOffer({ supplierId: "moq-50", supplierName: "MOQ 50", leadTimeDays: 3, minimumOrderQuantity: 50 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  assert.equal(decision.selectedSupplier, null);
  assert.equal(decision.status, "no-eligible-supplier");
  assert.equal(decision.confirmedIncomingUnits, 10);
});

test("16. Confirmed incoming stock prevents duplicate purchasing where it fully covers the requirement", () => {
  const data = buildScenarioData({
    onHandUnits: 20,
    dailyDemand: 4,
    leadTimeDays: 7,
    safetyStockDays: 5,
    confirmedIncomingTransfers: [{
      id: "confirmed-2",
      facilityId: "facility-a",
      medicineId: "med-1",
      expectedArrivalDate: isoDay(FIXED_NOW, 4),
      batches: [{ id: "inc-2", quantity: 30, expiryDate: isoDay(FIXED_NOW, 180) }]
    }]
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Supplier", leadTimeDays: 3, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "slow", supplierName: "Slow Supplier", leadTimeDays: 9, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  assert.equal(decision.status, "confirmed-incoming");
  assert.equal(decision.confirmedIncomingUnits, 30);
  assert.equal(decision.selectedSupplier, null);
  assert.equal(decision.recommendedPurchaseUnits, 0);
  assert.equal(decision.estimatedCost, null);
  assert.match(decision.explanation, /confirmed incoming/i);
});

test("17. Supplier offers that create unacceptable expiry exposure across the projected position are rejected", () => {
  // Existing 30 units expire day 18 (demand 2/day -> 36 max demand -> 0 at risk before purchase).
  // Adding 6 units expiring day 16 (lead=10, shelfLife=6 -> rejected by min shelf life) and 10 units at lead=12, shelfLife=6?
  // Wait: test both shelfLife <= 7 AND projected-position FEFO displacement.
  const data = buildScenarioData({
    onHandUnits: 30,
    dailyDemand: 2,
    leadTimeDays: 12,
    safetyStockDays: 8,
    batches: [{ id: "existing-18d", quantity: 30, expiryDate: isoDay(FIXED_NOW, 18) }]
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    // lead=10, safety=8 -> ROP=36 -> qty=6 (>= MOQ 5), rejected by shelfLifeDays <= 7
    buildOffer({ supplierId: "too-short", supplierName: "Too Short", leadTimeDays: 10, minimumOrderQuantity: 5, shelfLifeDays: 7 }),
    // lead=4, safety=8 -> ROP=24 -> net=0? Wait: use lead=10, shelfLife=7 vs displacement at lead=12:
    // At lead=12, qty=10, shelfLife=8 -> expires day 20 (>18). To expire BEFORE day 18 with qty >= 5, lead=4 + shelfLife=12 = day 16 if ROP > 30!
    // Use lead=9, safety=11 -> ROP=40, existing=30 -> at lead=9 (qty=8), shelfLife=8 -> expires day 17 (< day 18)!
    // Let's test displacement cleanly in the dedicated data block below.
    buildOffer({ supplierId: "long-dated", supplierName: "Long Dated", leadTimeDays: 10, minimumOrderQuantity: 5, shelfLifeDays: 180 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  const shortRejected = decision.supplierOptions.find((option) => option.supplierId === "too-short");
  assert.equal(shortRejected?.eligible, false);
  assert.match(shortRejected?.exclusionReason ?? "", /shelf-life days/i);

  const displacementData = buildScenarioData({
    onHandUnits: 30,
    dailyDemand: 2,
    leadTimeDays: 12,
    safetyStockDays: 11,
    batches: [{ id: "existing-18d", quantity: 30, expiryDate: isoDay(FIXED_NOW, 18) }]
  });
  const displacementPlan = createSupplyPlan(displacementData, FIXED_NOW);
  const displacementOffers: SupplierCatalogOffer[] = [
    // lead=9, safety=11 -> ROP=40 -> qty=10; expires day 17 (<18) -> FEFO consumes new batch before existing-18d, causing 4 at-risk units on existing-18d!
    buildOffer({ supplierId: "displacer", supplierName: "Displacing Lot", leadTimeDays: 9, minimumOrderQuantity: 5, shelfLifeDays: 8 }),
    buildOffer({ supplierId: "safe", supplierName: "Safe Lot", leadTimeDays: 9, minimumOrderQuantity: 5, shelfLifeDays: 180 })
  ];
  const [displacementDecision] = createProcurementIntelligence(displacementData, displacementPlan, displacementOffers, FIXED_NOW);
  assert.ok(displacementDecision);
  const displacer = displacementDecision.supplierOptions.find((option) => option.supplierId === "displacer");
  assert.equal(displacer?.eligible, false);
  assert.ok((displacer?.expiryUnitsAtRisk ?? 0) > 0);
  assert.match(displacer?.exclusionReason ?? "", /projected inventory position/i);
  assert.equal(displacementDecision.selectedSupplier?.supplierId, "safe");
});

test("18. Eligible supplier shelf life and delivery arrival are handled correctly", () => {
  const data = buildScenarioData({ onHandUnits: 20, dailyDemand: 4, leadTimeDays: 7, safetyStockDays: 5 });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers = [
    buildOffer({ supplierId: "safe", supplierName: "Safe Medical", leadTimeDays: 3, minimumOrderQuantity: 5, shelfLifeDays: 180 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision && decision.selectedSupplier);
  assert.equal(decision.selectedSupplier.eligible, true);
  assert.equal(decision.selectedSupplier.expiryUnitsAtRisk, 0);
  assert.equal(decision.selectedSupplier.arrivesBeforeStockout, true);
  assert.equal(decision.selectedSupplier.deliveryRisk, "on-time");
  assert.equal(decision.selectedSupplier.expectedDeliveryDate, isoDay(FIXED_NOW, 3));
});

test("19. Existing Standard Mode planning behavior remains unchanged", () => {
  const standardData = generateSyntheticData(FIXED_NOW);
  const standardDataBefore = structuredClone(standardData);
  const standardPlan = createSupplyPlan(standardData, FIXED_NOW);
  const standardPlanBefore = structuredClone(standardPlan);
  const standardCatalog = generateSyntheticSupplierCatalog(standardData.medicines);
  const standardProcurement = createProcurementIntelligence(standardData, standardPlan, standardCatalog, FIXED_NOW);

  assert.equal(standardData.facilities.length, 5);
  assert.equal(standardData.medicines.length, 20);
  assert.equal(standardPlan.assessments.length, 100);
  assert.equal(standardData.consumption.length, 9000);
  assert.ok(standardProcurement.length > 0);
  assert.deepEqual(standardData, standardDataBefore);
  assert.deepEqual(standardPlan, standardPlanBefore);

  for (const purchase of standardPlan.procurement) {
    const item = standardProcurement.find(
      (entry) => entry.medicineId === purchase.medicineId && entry.facilityName === purchase.facilityName
    );
    assert.ok(item, `Missing procurement intelligence entry for ${purchase.facilityName} ${purchase.medicineName}`);
    assert.equal(item.requiredPurchaseUnits, purchase.units);
  }
});

test("20. Competition Mode starting inventory remains unchanged and Facility C Medicine Z reports no-purchase-needed", () => {
  const { plan, items } = competitionContext();
  const expectedStartingQuantities = new Map([
    ["facility-a:medicine-x", 5], ["facility-a:medicine-y", 80], ["facility-a:medicine-z", 20],
    ["facility-b:medicine-x", 100], ["facility-b:medicine-y", 10], ["facility-b:medicine-z", 15],
    ["facility-c:medicine-x", 20], ["facility-c:medicine-y", 15], ["facility-c:medicine-z", 120]
  ]);

  for (const [key, expectedUnits] of expectedStartingQuantities) {
    const [facilityId, medicineId] = key.split(":");
    const assessment = plan.assessments.find(
      (entry) => entry.facilityId === facilityId && entry.medicineId === medicineId
    );
    assert.equal(assessment?.onHandUnits, expectedUnits, key);
  }

  const facilityCZ = items.find((entry) => entry.inventoryId === "inventory-facility-c-medicine-z");
  assert.equal(facilityCZ?.status, "no-purchase-needed");
  assert.equal(facilityCZ?.recommendedPurchaseUnits, 0);
});

const BASELINE_CRISIS: CrisisScenario = {
  demandIncreasePercent: 0,
  supplierDelayDays: 0,
  inventoryReductionPercent: 0,
  transportDisruption: "normal",
  closedFacilityId: null
};

test("21. Crisis-adjusted demand, supplier delay, and inventory reduction update procurement intelligence and decision briefs", () => {
  const data = generateCompetitionData(FIXED_NOW);
  const baselineResult = runCrisisSimulation(data, BASELINE_CRISIS, FIXED_NOW);
  const crisisResult = runCrisisSimulation(
    data,
    {
      ...BASELINE_CRISIS,
      demandIncreasePercent: 40,
      supplierDelayDays: 5,
      inventoryReductionPercent: 20
    },
    FIXED_NOW
  );

  const baselineBY = baselineResult.procurementIntelligence.find((item) => item.inventoryId === "inventory-facility-b-medicine-y");
  const crisisBY = crisisResult.procurementIntelligence.find((item) => item.inventoryId === "inventory-facility-b-medicine-y");
  assert.ok(baselineBY?.selectedSupplier && crisisBY?.selectedSupplier);
  assert.ok(crisisBY.forecastDailyDemand > baselineBY.forecastDailyDemand);
  assert.ok(crisisBY.reorderPointUnits > baselineBY.reorderPointUnits);
  assert.ok(crisisBY.currentUsableStockUnits < baselineBY.currentUsableStockUnits);
  assert.ok(crisisBY.recommendedPurchaseUnits > baselineBY.recommendedPurchaseUnits);
  assert.equal(
    crisisBY.selectedSupplier.leadTimeDays,
    (crisisBY.supplierOptions.find((o) => o.supplierId === crisisBY.selectedSupplier?.supplierId)?.leadTimeDays ?? 0)
  );
  assert.ok(
    crisisBY.supplierOptions.every((option) => {
      const baseOption = baselineBY.supplierOptions.find((b) => b.supplierId === option.supplierId);
      return !baseOption || option.leadTimeDays === baseOption.leadTimeDays + 5;
    })
  );
  assert.match(crisisBY.explanation, /Crisis scenario/i);
  assert.ok(crisisResult.decisionBriefs.some((brief) => brief.kind === "procurement" && /Simulated crisis/i.test(brief.problem)));
});

test("22. Facility closure removes closed facility procurement and reflects demand redistribution at open facilities", () => {
  const data = generateCompetitionData(FIXED_NOW);
  const baselineResult = runCrisisSimulation(data, BASELINE_CRISIS, FIXED_NOW);
  const closureResult = runCrisisSimulation(
    data,
    { ...BASELINE_CRISIS, closedFacilityId: "facility-a" },
    FIXED_NOW
  );

  assert.equal(closureResult.procurementIntelligence.some((item) => item.facilityId === "facility-a"), false);
  const baselineBY = baselineResult.procurementIntelligence.find((item) => item.inventoryId === "inventory-facility-b-medicine-y");
  const closureBY = closureResult.procurementIntelligence.find((item) => item.inventoryId === "inventory-facility-b-medicine-y");
  assert.ok(baselineBY && closureBY);
  assert.ok(closureBY.forecastDailyDemand > baselineBY.forecastDailyDemand);
  assert.ok(closureBY.recommendedPurchaseUnits > baselineBY.recommendedPurchaseUnits);
  assert.match(closureBY.explanation, /Facility A closed and demand redistributed/i);
});

test("23. Crisis simulation accounts for safe transfers without duplicate purchasing and reacts when transport is blocked", () => {
  const data = generateCompetitionData(FIXED_NOW);
  const normalResult = runCrisisSimulation(data, BASELINE_CRISIS, FIXED_NOW);
  const blockedResult = runCrisisSimulation(
    data,
    { ...BASELINE_CRISIS, transportDisruption: "blocked" },
    FIXED_NOW
  );

  const normalAX = normalResult.procurementIntelligence.find((item) => item.inventoryId === "inventory-facility-a-medicine-x");
  const blockedAX = blockedResult.procurementIntelligence.find((item) => item.inventoryId === "inventory-facility-a-medicine-x");
  assert.ok(normalAX && blockedAX);
  assert.equal(normalAX.status, "transfer-preferred");
  assert.equal(normalAX.safeTransferCoverageUnits, 17);
  assert.equal(normalAX.recommendedPurchaseUnits, 0);

  assert.equal(blockedAX.safeTransferCoverageUnits, 0);
  assert.equal(blockedAX.projectedPostTransferStockUnits, blockedAX.currentUsableStockUnits);
  assert.equal(blockedAX.status, "purchase");
  assert.ok(blockedAX.recommendedPurchaseUnits > 0);
  assert.match(blockedAX.explanation, /transport routes blocked/i);
});

test("24. Confirmed incoming stock prevents duplicate procurement under crisis simulation", () => {
  const data = buildScenarioData({
    onHandUnits: 20,
    dailyDemand: 4,
    leadTimeDays: 7,
    safetyStockDays: 5,
    confirmedIncomingTransfers: [{
      id: "crisis-confirmed-1",
      facilityId: "facility-a",
      medicineId: "med-1",
      expectedArrivalDate: isoDay(FIXED_NOW, 3),
      batches: [{ id: "inc-crisis-1", quantity: 60, expiryDate: isoDay(FIXED_NOW, 180) }]
    }]
  });
  const offers = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Supplier", leadTimeDays: 3, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "slow", supplierName: "Slow Supplier", leadTimeDays: 7, minimumOrderQuantity: 5 })
  ];

  const crisisResult = runCrisisSimulation(
    data,
    { ...BASELINE_CRISIS, demandIncreasePercent: 20, supplierDelayDays: 1 },
    FIXED_NOW,
    offers
  );
  const [decision] = crisisResult.procurementIntelligence;
  assert.ok(decision);
  assert.equal(decision.status, "confirmed-incoming");
  assert.equal(decision.confirmedIncomingUnits, 60);
  assert.equal(decision.recommendedPurchaseUnits, 0);
  assert.equal(decision.selectedSupplier, null);
});

test("25. Partial transfer under crisis retains a conditional contingency fallback without adding it to the order", () => {
  const data = buildScenarioData({
    onHandUnits: 20,
    dailyDemand: 4,
    leadTimeDays: 7,
    safetyStockDays: 6,
    donorOnHandUnits: 120,
    donorDailyDemand: 1,
    routeDurationDays: 1,
    routeCapacityUnits: 15
  });
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Supplier", leadTimeDays: 3, unitPrice: 1.4, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "standard", supplierName: "Standard Supplier", leadTimeDays: 5, unitPrice: 1.0, minimumOrderQuantity: 5 })
  ];

  const crisisResult = runCrisisSimulation(
    data,
    { ...BASELINE_CRISIS, demandIncreasePercent: 20 },
    FIXED_NOW,
    offers
  );
  const decision = crisisResult.procurementIntelligence.find((item) => item.facilityId === "facility-a");
  assert.ok(decision && decision.selectedSupplier && decision.fallbackSupplier);
  assert.equal(decision.status, "purchase");
  assert.equal(decision.safeTransferCoverageUnits, 15);
  assert.equal(decision.recommendedPurchaseUnits, decision.selectedSupplier.purchaseQuantity);
  assert.ok(decision.fallbackSupplier.purchaseQuantity > decision.selectedSupplier.purchaseQuantity);
  assert.notEqual(
    decision.recommendedPurchaseUnits,
    decision.selectedSupplier.purchaseQuantity + decision.fallbackSupplier.purchaseQuantity
  );
});

test("26. No-disruption crisis mode matches baseline plan and baseline procurement intelligence", () => {
  const data = generateCompetitionData(FIXED_NOW);
  const baselinePlan = createSupplyPlan(data, FIXED_NOW);
  const catalog = generateSyntheticSupplierCatalog(data.medicines);
  const baselineProcurement = createProcurementIntelligence(data, baselinePlan, catalog, FIXED_NOW);
  const crisisResult = runCrisisSimulation(data, BASELINE_CRISIS, FIXED_NOW);

  assert.deepEqual(crisisResult.simulatedPlan, baselinePlan);
  assert.deepEqual(crisisResult.simulated, crisisResult.baseline);
  assert.deepEqual(crisisResult.procurementIntelligence, baselineProcurement);
  assert.equal(crisisResult.decisionBriefs.some((brief) => /Simulated crisis/i.test(brief.problem)), false);
});

test("27. Transfer-preferred fallback keeps transfer-preferred guidance even when conditional fallback supplier is late", () => {
  const { items } = competitionContext();
  const facilityAZ = items.find((item) => item.inventoryId === "inventory-facility-a-medicine-z");

  assert.ok(facilityAZ);
  assert.equal(facilityAZ.status, "transfer-preferred");
  assert.equal(facilityAZ.safeTransferCoverageUnits, 60);
  assert.equal(facilityAZ.fallbackSupplier?.deliveryRisk, "late");
  assert.match(facilityAZ.fallback, /If the safe transfer is delayed or rejected/i);
  assert.doesNotMatch(facilityAZ.fallback, /Use a safe inter-facility transfer if available/i);
});

test("28. Decision brief recommendedAction starts with a capital letter", () => {
  const { data, plan, items } = competitionContext();
  const transferBriefs = createDecisionBriefs(plan, { procurementIntelligence: items });
  for (const brief of transferBriefs) {
    assert.match(brief.recommendedAction, /^[A-Z]/, `Expected capitalized recommendedAction for ${brief.id}: ${brief.recommendedAction}`);
  }

  const purchaseOnlyData = buildScenarioData({ onHandUnits: 20, dailyDemand: 4, leadTimeDays: 7, safetyStockDays: 5 });
  const purchaseOnlyPlan = createSupplyPlan(purchaseOnlyData, FIXED_NOW);
  const purchaseOffers = [buildOffer({ supplierId: "fast", supplierName: "Fast Medical", leadTimeDays: 2, minimumOrderQuantity: 5 })];
  const purchaseIntel = createProcurementIntelligence(purchaseOnlyData, purchaseOnlyPlan, purchaseOffers, FIXED_NOW);
  const purchaseBriefs = createDecisionBriefs(purchaseOnlyPlan, { procurementIntelligence: purchaseIntel });
  for (const brief of purchaseBriefs) {
    assert.match(brief.recommendedAction, /^[A-Z]/, `Expected capitalized recommendedAction for ${brief.id}: ${brief.recommendedAction}`);
  }
  assert.equal(data.facilities.length, 3);
});

test("29. Confirmed incoming arriving after projected stockout does not suppress an on-time emergency supplier order", () => {
  // 12 on hand at 4/day => stockout in 3.0 days. Facility lead=10, safety=5 => ROP=60 (required=48).
  // Confirmed 60 units arrive on day 8 (after day-3 stockout); Fast supplier delivers in 2 days (before stockout).
  const data = buildScenarioData({
    onHandUnits: 12,
    dailyDemand: 4,
    leadTimeDays: 10,
    safetyStockDays: 5,
    confirmedIncomingTransfers: [{
      id: "late-confirmed-1",
      facilityId: "facility-a",
      medicineId: "med-1",
      expectedArrivalDate: isoDay(FIXED_NOW, 8),
      batches: [{ id: "inc-late-1", quantity: 60, expiryDate: isoDay(FIXED_NOW, 180) }]
    }]
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers: SupplierCatalogOffer[] = [
    buildOffer({ supplierId: "fast", supplierName: "Fast Emergency", leadTimeDays: 2, minimumOrderQuantity: 5 }),
    buildOffer({ supplierId: "slow", supplierName: "Slow Wholesale", leadTimeDays: 9, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  assert.equal(decision.confirmedIncomingUnits, 60);
  assert.equal(decision.status, "purchase");
  assert.equal(decision.selectedSupplier?.supplierId, "fast");
  assert.equal(decision.recommendedPurchaseUnits, 16);
});

test("30. Effective order minimum enforces medicine packSize when higher than supplier MOQ without inflating quantities", () => {
  // 24 on hand, 4/day, lead=4, safety=4 => ROP=32, need=8. PackSize=10, supplier MOQ=5.
  // Should reject the 8-unit order rather than allowing a sub-pack order or inflating to 10.
  const data = buildScenarioData({
    onHandUnits: 24,
    dailyDemand: 4,
    leadTimeDays: 4,
    safetyStockDays: 4,
    packSize: 10
  });
  const plan = createSupplyPlan(data, FIXED_NOW);
  const offers = [
    buildOffer({ supplierId: "sub-pack-moq", supplierName: "Sub-Pack MOQ", leadTimeDays: 4, minimumOrderQuantity: 5 })
  ];

  const [decision] = createProcurementIntelligence(data, plan, offers, FIXED_NOW);
  assert.ok(decision);
  assert.equal(decision.requiredPurchaseUnits, 8);
  assert.equal(decision.status, "no-eligible-supplier");
  assert.equal(decision.recommendedPurchaseUnits, 0);
  assert.equal(decision.supplierOptions[0]?.eligible, false);
  assert.equal(decision.supplierOptions[0]?.purchaseQuantity, 8);
  assert.match(decision.supplierOptions[0]?.exclusionReason ?? "", /pack size/i);
});
