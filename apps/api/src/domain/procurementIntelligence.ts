import type {
  InventoryBatch,
  InventoryRecord,
  InventoryAssessment,
  ProcurementDecisionStatus,
  ProcurementIntelligenceItem,
  RankedSupplierOption,
  SupplyPlan,
  SupplierCatalogOffer,
  SyntheticSupplyData
} from "@medsupply/contracts";
import { calculateBatchExpiryAssessments, calculateCurrentUsableStock } from "./supplyPlan.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_SHELF_LIFE_AT_DELIVERY_DAYS = 7;

interface ProjectedPosition {
  record: InventoryRecord;
  availableFromDays: Map<string, number>;
  totalBeforeRisk?: number;
}

interface SupplierOptionDraft {
  offer: SupplierCatalogOffer;
  purchaseQuantity: number;
  estimatedCost: number;
  expectedDeliveryDate: string;
  deliveryRisk: RankedSupplierOption["deliveryRisk"];
  arrivesBeforeStockout: boolean | null;
  deliverySuitabilityScore: number;
  priceScore: number;
  rankScore: number;
  eligible: boolean;
  exclusionReason: string | null;
  expiryUnitsAtRisk: number;
}

function utcDay(now: Date, offset = 0): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + offset * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function daysUntilDate(date: string, now: Date): number {
  const target = new Date(`${date}T00:00:00.000Z`).getTime();
  const today = new Date(`${utcDay(now)}T00:00:00.000Z`).getTime();
  return Math.max(0, Math.ceil((target - today) / DAY_MS));
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function projectedPosition(
  confirmedTransfers: NonNullable<SyntheticSupplyData["confirmedIncomingTransfers"]>,
  medicineTransfers: SupplyPlan["transfers"],
  record: InventoryRecord,
  now: Date,
  options: { includeInboundTransfers: boolean; includeConfirmedIncoming: boolean }
): ProjectedPosition {
  const batches = new Map(record.batches.map((batch) => [batch.id, { ...batch }]));
  const availableFromDays = new Map(record.batches.map((batch) => [batch.id, 0]));
  let onHandUnits = record.onHandUnits;

  for (const transfer of medicineTransfers) {
    if (transfer.fromFacilityId === record.facilityId) {
      for (const allocation of transfer.batchAllocations) {
        const batch = batches.get(allocation.batchId);
        if (!batch) continue;
        const remaining = Math.max(0, batch.quantity - allocation.units);
        if (remaining === 0) {
          batches.delete(allocation.batchId);
          availableFromDays.delete(allocation.batchId);
        } else {
          batches.set(allocation.batchId, { ...batch, quantity: remaining });
        }
      }
      onHandUnits = Math.max(0, onHandUnits - transfer.units);
    }
    if (options.includeInboundTransfers && transfer.toFacilityId === record.facilityId) {
      transfer.batchAllocations.forEach((allocation, index) => {
        const id = `planned-${transfer.id}-${index}`;
        batches.set(id, { id, quantity: allocation.units, expiryDate: allocation.expiryDate });
        availableFromDays.set(id, transfer.routeDurationDays);
      });
      onHandUnits += transfer.units;
    }
  }

  if (options.includeConfirmedIncoming) {
    for (const confirmed of confirmedTransfers) {
      const arrivalDays = daysUntilDate(confirmed.expectedArrivalDate, now);
      for (const batch of confirmed.batches) {
        const id = `confirmed-${confirmed.id}-${batch.id}`;
        batches.set(id, { ...batch, id });
        availableFromDays.set(id, arrivalDays);
        onHandUnits += batch.quantity;
      }
    }
  }

  return {
    record: { ...record, onHandUnits, batches: [...batches.values()] },
    availableFromDays
  };
}

function confirmedIncomingByDelivery(
  confirmedTransfers: NonNullable<SyntheticSupplyData["confirmedIncomingTransfers"]>,
  deliveryDate: string
): number {
  let total = 0;
  for (const transfer of confirmedTransfers) {
    if (transfer.expectedArrivalDate > deliveryDate) continue;
    for (const batch of transfer.batches) total += batch.quantity;
  }
  return total;
}

function confirmedIncomingForOffer(
  confirmedTransfers: NonNullable<SyntheticSupplyData["confirmedIncomingTransfers"]>,
  offerHorizonDate: string,
  predictedDaysToStockout: number | null,
  offerLeadTimeDays: number,
  now: Date
): number {
  const mustBeatImmediateStockout = predictedDaysToStockout !== null && offerLeadTimeDays < predictedDaysToStockout;
  let total = 0;
  for (const transfer of confirmedTransfers) {
    if (transfer.expectedArrivalDate > offerHorizonDate) continue;
    if (mustBeatImmediateStockout && daysUntilDate(transfer.expectedArrivalDate, now) >= predictedDaysToStockout) continue;
    for (const batch of transfer.batches) total += batch.quantity;
  }
  return total;
}

function confirmedIncomingHorizonDays(record: InventoryRecord, offers: SupplierCatalogOffer[]): number {
  const maxOfferLeadTime = offers.reduce((max, offer) => Math.max(max, offer.leadTimeDays), 0);
  return Math.max(record.leadTimeDays, maxOfferLeadTime);
}

function safeTransferUnits(
  medicineTransfers: SupplyPlan["transfers"],
  facilityId: string
): { inbound: number; outbound: number } {
  let inbound = 0;
  let outbound = 0;
  for (const transfer of medicineTransfers) {
    if (transfer.toFacilityId === facilityId) inbound += transfer.units;
    if (transfer.fromFacilityId === facilityId) outbound += transfer.units;
  }
  return { inbound, outbound };
}

function evaluateOffer(
  offer: SupplierCatalogOffer,
  purchaseQuantity: number,
  assessment: InventoryAssessment,
  position: ProjectedPosition,
  now: Date
): SupplierOptionDraft {
  const expectedDeliveryDate = utcDay(now, offer.leadTimeDays);
  const arrivesBeforeStockout = assessment.predictedDaysToStockout === null
    ? null
    : offer.leadTimeDays < assessment.predictedDaysToStockout;
  const deliveryRisk: RankedSupplierOption["deliveryRisk"] = arrivesBeforeStockout === null
    ? "no-stockout-date"
    : arrivesBeforeStockout
      ? "on-time"
      : "late";
  const deliverySuitabilityScore = assessment.predictedDaysToStockout === null
    ? 100
    : assessment.predictedDaysToStockout <= 0
      ? 0
      : Math.round(Math.max(0, Math.min(100,
        (1 - offer.leadTimeDays / assessment.predictedDaysToStockout) * 100
      )));
  const expectedCost = roundMoney(purchaseQuantity * offer.unitPrice);
  let expiryUnitsAtRisk = 0;
  let exclusionReason: string | null = null;

  const effectiveMoq = Math.max(offer.minimumOrderQuantity, position.record.packSize);
  if (purchaseQuantity <= 0) exclusionReason = "No purchase quantity is required for this supplier lead time.";
  else if (effectiveMoq > purchaseQuantity) {
    exclusionReason = offer.minimumOrderQuantity >= position.record.packSize
      ? `Supplier MOQ is ${offer.minimumOrderQuantity} units; quantity will not be rounded up from ${purchaseQuantity}.`
      : `Pack size minimum is ${position.record.packSize} units (supplier MOQ ${offer.minimumOrderQuantity}); quantity will not be rounded up from ${purchaseQuantity}.`;
  } else if (offer.availableUnits < purchaseQuantity) {
    exclusionReason = `Supplier has ${offer.availableUnits} units available, below the ${purchaseQuantity}-unit requirement.`;
  } else if (offer.shelfLifeDays <= MIN_SHELF_LIFE_AT_DELIVERY_DAYS) {
    exclusionReason = `Only ${offer.shelfLifeDays} shelf-life days are offered after delivery; more than ${MIN_SHELF_LIFE_AT_DELIVERY_DAYS} are required.`;
  } else {
    const purchaseBatchId = `supplier-${offer.supplierId}-${assessment.inventoryId}`;
    const purchaseBatch: InventoryBatch = {
      id: purchaseBatchId,
      quantity: purchaseQuantity,
      expiryDate: utcDay(now, offer.leadTimeDays + offer.shelfLifeDays)
    };
    if (position.totalBeforeRisk === undefined) {
      const before = calculateBatchExpiryAssessments(
        position.record,
        assessment.forecastDailyDemand,
        now,
        position.availableFromDays
      );
      position.totalBeforeRisk = before.reduce((sum, batch) => sum + batch.unitsAtRisk, 0);
    }
    const afterRecord: InventoryRecord = {
      ...position.record,
      onHandUnits: position.record.onHandUnits + purchaseQuantity,
      batches: [...position.record.batches, purchaseBatch]
    };
    const afterAvailability = new Map(position.availableFromDays);
    afterAvailability.set(purchaseBatchId, offer.leadTimeDays);
    const after = calculateBatchExpiryAssessments(afterRecord, assessment.forecastDailyDemand, now, afterAvailability);
    const addedBatch = after.find((batch) => batch.batchId === purchaseBatchId);
    const addedBatchRisk = addedBatch?.unitsAtRisk ?? purchaseQuantity;
    const totalBeforeRisk = position.totalBeforeRisk;
    const totalAfterRisk = after.reduce((sum, batch) => sum + batch.unitsAtRisk, 0);
    const netPositionRiskIncrease = Math.max(0, totalAfterRisk - totalBeforeRisk);
    expiryUnitsAtRisk = Math.max(addedBatchRisk, netPositionRiskIncrease);
    if (addedBatchRisk > 0 || totalAfterRisk > totalBeforeRisk) {
      exclusionReason = `The ${purchaseQuantity}-unit order is projected to increase expiry exposure across the projected inventory position by ${expiryUnitsAtRisk} unit(s).`;
    }
  }

  return {
    offer,
    purchaseQuantity,
    estimatedCost: expectedCost,
    expectedDeliveryDate,
    deliveryRisk,
    arrivesBeforeStockout,
    deliverySuitabilityScore,
    priceScore: 0,
    rankScore: 0,
    eligible: exclusionReason === null,
    exclusionReason,
    expiryUnitsAtRisk
  };
}

function rankOffers(drafts: SupplierOptionDraft[]): RankedSupplierOption[] {
  const eligible = drafts.filter((draft) => draft.eligible);
  const prices = eligible.map((draft) => draft.offer.unitPrice);
  const minimumPrice = Math.min(...prices);
  const maximumPrice = Math.max(...prices);
  const scored = drafts.map((draft) => {
    const priceScore = !draft.eligible || maximumPrice === minimumPrice
      ? draft.eligible ? 100 : 0
      : Math.round((maximumPrice - draft.offer.unitPrice) / (maximumPrice - minimumPrice) * 100);
    const rankScore = draft.eligible
      ? Math.round(draft.deliverySuitabilityScore * 0.6 + draft.offer.reliabilityPercent * 0.25 + priceScore * 0.15)
      : 0;
    return { ...draft, priceScore, rankScore };
  });
  const orderedEligible = scored.filter((draft) => draft.eligible).sort((left, right) =>
    Number(right.arrivesBeforeStockout === true) - Number(left.arrivesBeforeStockout === true)
    || right.rankScore - left.rankScore
    || left.offer.leadTimeDays - right.offer.leadTimeDays
    || left.offer.unitPrice - right.offer.unitPrice
  );
  const rankBySupplier = new Map(orderedEligible.map((draft, index) => [draft.offer.supplierId, index + 1]));

  return scored
    .sort((left, right) => {
      const leftRank = rankBySupplier.get(left.offer.supplierId) ?? Number.MAX_SAFE_INTEGER;
      const rightRank = rankBySupplier.get(right.offer.supplierId) ?? Number.MAX_SAFE_INTEGER;
      return leftRank - rightRank || left.offer.supplierName.localeCompare(right.offer.supplierName);
    })
    .map((draft) => ({
      ...draft.offer,
      rank: rankBySupplier.get(draft.offer.supplierId) ?? null,
      purchaseQuantity: draft.purchaseQuantity,
      estimatedCost: draft.estimatedCost,
      expectedDeliveryDate: draft.expectedDeliveryDate,
      deliveryRisk: draft.deliveryRisk,
      arrivesBeforeStockout: draft.arrivesBeforeStockout,
      deliverySuitabilityScore: draft.deliverySuitabilityScore,
      priceScore: draft.priceScore,
      rankScore: draft.rankScore,
      eligible: draft.eligible,
      exclusionReason: draft.exclusionReason,
      expiryUnitsAtRisk: draft.expiryUnitsAtRisk
    }));
}

function urgency(assessment: InventoryAssessment): ProcurementIntelligenceItem["urgency"] {
  if (assessment.predictedDaysToStockout !== null && assessment.predictedDaysToStockout <= 3) return "critical";
  if (assessment.predictedDaysToStockout !== null && assessment.predictedDaysToStockout <= 7) return "high";
  if (assessment.stockoutRisk || assessment.shortageUnits > 0) return "moderate";
  return "routine";
}

function quoteDrafts(
  offers: SupplierCatalogOffer[],
  purchaseQuantityForOffer: (offer: SupplierCatalogOffer) => number,
  assessment: InventoryAssessment,
  position: ProjectedPosition,
  now: Date
): SupplierOptionDraft[] {
  return offers.map((offer) => evaluateOffer(offer, purchaseQuantityForOffer(offer), assessment, position, now));
}

export function createProcurementIntelligence(
  data: SyntheticSupplyData,
  plan: SupplyPlan,
  supplierCatalog: SupplierCatalogOffer[],
  now: Date,
  options?: { crisisSummary?: string }
): ProcurementIntelligenceItem[] {
  const inventoryById = new Map(data.inventory.map((item) => [item.id, item]));
  const offersByMedicine = new Map<string, SupplierCatalogOffer[]>();
  for (const offer of supplierCatalog) {
    let list = offersByMedicine.get(offer.medicineId);
    if (!list) {
      list = [];
      offersByMedicine.set(offer.medicineId, list);
    }
    list.push(offer);
  }
  const procurementByKey = new Map<string, SupplyPlan["procurement"][number]>();
  for (const item of plan.procurement) {
    procurementByKey.set(`${item.medicineId}:${item.facilityName}`, item);
  }
  const transfersByMedicine = new Map<string, SupplyPlan["transfers"]>();
  for (const transfer of plan.transfers) {
    let list = transfersByMedicine.get(transfer.medicineId);
    if (!list) {
      list = [];
      transfersByMedicine.set(transfer.medicineId, list);
    }
    list.push(transfer);
  }
  const confirmedByPair = new Map<string, NonNullable<SyntheticSupplyData["confirmedIncomingTransfers"]>>();
  for (const confirmed of data.confirmedIncomingTransfers ?? []) {
    const key = `${confirmed.facilityId}:${confirmed.medicineId}`;
    let list = confirmedByPair.get(key);
    if (!list) {
      list = [];
      confirmedByPair.set(key, list);
    }
    list.push(confirmed);
  }

  return plan.assessments.flatMap((assessment) => {
    const record = inventoryById.get(assessment.inventoryId);
    if (!record) return [];
    const medicineTransfers = transfersByMedicine.get(record.medicineId) ?? [];
    const transferVolumes = safeTransferUnits(medicineTransfers, record.facilityId);
    const safeTransferCoverageUnits = transferVolumes.inbound;
    const procurement = procurementByKey.get(`${record.medicineId}:${record.facilityName}`);
    const needsReview = Boolean(procurement)
      || assessment.stockoutRisk
      || assessment.shortageUnits > 0
      || safeTransferCoverageUnits > 0;
    if (!needsReview) return [];

    const confirmedTransfers = confirmedByPair.get(`${record.facilityId}:${record.medicineId}`) ?? [];
    const usableStock = calculateCurrentUsableStock(record, assessment.forecastDailyDemand, now);
    const postTransferPosition = projectedPosition(confirmedTransfers, medicineTransfers, record, now, {
      includeInboundTransfers: true,
      includeConfirmedIncoming: false
    });
    const projectedPostTransferStockUnits = calculateCurrentUsableStock(
      postTransferPosition.record,
      assessment.forecastDailyDemand,
      now
    );
    const positionWithTransfers = confirmedTransfers.length === 0
      ? postTransferPosition
      : projectedPosition(confirmedTransfers, medicineTransfers, record, now, {
          includeInboundTransfers: true,
          includeConfirmedIncoming: true
        });
    const medicineOffers = offersByMedicine.get(record.medicineId) ?? [];
    const evaluationHorizonDays = confirmedIncomingHorizonDays(record, medicineOffers);
    const evaluationHorizonDate = utcDay(now, evaluationHorizonDays);
    const confirmedIncomingUnits = confirmedIncomingByDelivery(confirmedTransfers, evaluationHorizonDate);

    const candidateNeeds = medicineOffers.map((offer) => {
      const supplierReorderPoint = Math.ceil(assessment.forecastDailyDemand * (offer.leadTimeDays + record.safetyStockDays));
      const leadTimeAdjustment = supplierReorderPoint - assessment.reorderPointUnits;
      const offerHorizonDate = utcDay(now, Math.max(record.leadTimeDays, offer.leadTimeDays));
      const confirmedForOffer = confirmedIncomingForOffer(
        confirmedTransfers,
        offerHorizonDate,
        assessment.predictedDaysToStockout,
        offer.leadTimeDays,
        now
      );
      const netUnits = procurement
        ? Math.max(0, procurement.units + leadTimeAdjustment - confirmedForOffer)
        : Math.max(0, supplierReorderPoint - usableStock - transferVolumes.inbound + transferVolumes.outbound - confirmedForOffer);
      const fallbackUnits = Math.max(
        0,
        supplierReorderPoint - usableStock + transferVolumes.outbound - confirmedForOffer
      );
      return { offer, netUnits, fallbackUnits };
    });

    const netUnitsBySupplier = new Map(candidateNeeds.map((item) => [item.offer.supplierId, item.netUnits]));
    const fallbackUnitsBySupplier = new Map(candidateNeeds.map((item) => [item.offer.supplierId, item.fallbackUnits]));

    const transferSuccessOptions = rankOffers(quoteDrafts(
      medicineOffers,
      (offer) => netUnitsBySupplier.get(offer.supplierId) ?? 0,
      assessment,
      positionWithTransfers,
      now
    ));
    const eligibleSuccessOptions = transferSuccessOptions.filter((option) => option.eligible);
    const selectedSuccessSupplier = eligibleSuccessOptions.find((option) => option.arrivesBeforeStockout === true)
      ?? eligibleSuccessOptions[0]
      ?? null;

    const positionWithoutInbound = safeTransferCoverageUnits > 0
      ? projectedPosition(confirmedTransfers, medicineTransfers, record, now, {
          includeInboundTransfers: false,
          includeConfirmedIncoming: true
        })
      : null;

    const contingencyOptions = positionWithoutInbound
      ? rankOffers(quoteDrafts(
          medicineOffers,
          (offer) => fallbackUnitsBySupplier.get(offer.supplierId) ?? 0,
          assessment,
          positionWithoutInbound,
          now
        ))
      : [];
    const eligibleContingencyOptions = contingencyOptions.filter((option) => option.eligible);
    const fallbackSupplier = eligibleContingencyOptions.find((option) => option.arrivesBeforeStockout === true)
      ?? eligibleContingencyOptions[0]
      ?? null;

    const requiredPurchaseUnits = procurement?.units ?? 0;
    const transferCovers = safeTransferCoverageUnits > 0
      && candidateNeeds.some((item) => item.netUnits === 0 && item.fallbackUnits > 0);
    const hasUncoveredPreStockoutNeed = assessment.predictedDaysToStockout !== null
      && candidateNeeds.some((item) => item.offer.leadTimeDays < assessment.predictedDaysToStockout! && item.netUnits > 0);
    const confirmedCovers = !transferCovers
      && confirmedIncomingUnits > 0
      && !hasUncoveredPreStockoutNeed
      && (candidateNeeds.every((item) => item.netUnits === 0)
        || (confirmedIncomingUnits >= requiredPurchaseUnits && candidateNeeds.some((item) => item.netUnits === 0)));
    const selectedSupplier = transferCovers || confirmedCovers ? null : selectedSuccessSupplier;
    const supplierOptions = transferCovers ? contingencyOptions : transferSuccessOptions;
    const recommendedPurchaseUnits = transferCovers || confirmedCovers ? 0 : selectedSupplier?.purchaseQuantity ?? 0;
    const status: ProcurementDecisionStatus = transferCovers
      ? "transfer-preferred"
      : confirmedCovers
        ? "confirmed-incoming"
        : recommendedPurchaseUnits > 0
          ? "purchase"
          : candidateNeeds.some((item) => item.netUnits === 0)
            ? "no-purchase-needed"
            : "no-eligible-supplier";
    const selectedCost = recommendedPurchaseUnits > 0 && selectedSupplier
      ? selectedSupplier.estimatedCost
      : null;
    const deliveryRisk = (selectedSupplier ?? fallbackSupplier)?.deliveryRisk;
    const baseExplanation = status === "transfer-preferred"
      ? `${safeTransferCoverageUnits} safe transfer unit(s) cover the immediate replenishment need (projected post-transfer stock: ${projectedPostTransferStockUnits} units), so no simultaneous supplier purchase is recommended.${fallbackSupplier ? ` Conditional contingency quote if the transfer fails: ${fallbackSupplier.supplierName} for ${fallbackSupplier.purchaseQuantity} units (not added to active purchases).` : " No supplier meets the contingency fallback quantity, MOQ, availability, and expiry checks."}`
      : status === "purchase" && selectedSupplier
        ? `The planner's ${requiredPurchaseUnits}-unit residual need is adjusted for ${selectedSupplier.leadTimeDays}-day supplier lead time and ${confirmedIncomingUnits} confirmed incoming unit(s)${safeTransferCoverageUnits > 0 ? `, net of ${safeTransferCoverageUnits} safe transfer unit(s)` : ""}. ${selectedSupplier.supplierName} ranks #${selectedSupplier.rank} by delivery suitability, reliability, and price.${fallbackSupplier ? ` A separate conditional contingency quote (${fallbackSupplier.supplierName}, ${fallbackSupplier.purchaseQuantity} units) is calculated if the planned transfer fails and is not added to the recommended order.` : ""}`
        : status === "confirmed-incoming"
          ? `${confirmedIncomingUnits} confirmed incoming unit(s) are scheduled within the ${evaluationHorizonDays}-day replenishment horizon; no duplicate purchase is recommended.`
          : status === "no-purchase-needed"
            ? `Current usable stock (${usableStock} units) and projected post-transfer stock (${projectedPostTransferStockUnits} units) cover shorter-lead-time supplier reorder points; no immediate purchase quantity is recommended.`
            : "No supplier offer satisfies the required quantity, MOQ, availability, and projected-position expiry checks without increasing the order beyond the calculated need.";
    const explanation = options?.crisisSummary
      ? `Crisis scenario (${options.crisisSummary}): ${baseExplanation}`
      : baseExplanation;
    const fallback = status === "transfer-preferred"
      ? fallbackSupplier?.deliveryRisk === "late"
        ? `If the safe transfer is delayed or rejected, place the conditional fallback quote only after recalculating the current stock gap and supplier lead time. Note: the conditional fallback arrives after the ${assessment.predictedDaysToStockout?.toFixed(2) ?? "unknown"}-day stockout projection, so arrange an approved expedited source if the transfer fails.`
        : "If the safe transfer is delayed or rejected, place the conditional fallback quote only after recalculating the current stock gap and supplier lead time."
      : deliveryRisk === "late"
        ? `No eligible supplier can deliver before the ${assessment.predictedDaysToStockout?.toFixed(2) ?? "unknown"}-day stockout projection. Use a safe inter-facility transfer if available; otherwise seek an approved expedited local source and update the plan.`
        : status === "no-eligible-supplier"
          ? "Do not inflate the order to satisfy MOQ. Seek an approved alternate supplier, consolidate a future order, or review safe network transfers."
          : "Recheck supplier availability and confirmed inbound dates before placing an order; recalculate if demand or expiry lots change.";

    return [{
      inventoryId: record.id,
      facilityId: record.facilityId,
      facilityName: record.facilityName,
      medicineId: record.medicineId,
      medicineName: record.medicineName,
      status,
      urgency: urgency(assessment),
      forecastDailyDemand: assessment.forecastDailyDemand,
      predictedDaysToStockout: assessment.predictedDaysToStockout,
      reorderPointUnits: assessment.reorderPointUnits,
      currentUsableStockUnits: usableStock,
      projectedPostTransferStockUnits,
      safeTransferCoverageUnits,
      confirmedIncomingUnits,
      requiredPurchaseUnits,
      recommendedPurchaseUnits,
      estimatedCost: selectedCost,
      selectedSupplier,
      fallbackSupplier,
      supplierOptions,
      explanation,
      fallback
    }];
  });
}
