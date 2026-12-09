import type {
  BatchExpiryAssessment,
  ConsumptionPoint,
  ConsumptionRecord,
  ForecastPoint,
  ExpiryTransferOpportunity,
  InventoryAssessment,
  InventoryRecord,
  ProcurementRecommendation,
  SupplyPlan,
  SyntheticSupplyData,
  TransferBatchAllocation,
  TransferExpiryCheck,
  TransferProposal,
  TransportRoute
} from "@medsupply/contracts";

const HISTORY_WINDOW_DAYS = 28;
const FORECAST_HORIZON_DAYS = 14;
const EXPIRY_ALERT_WINDOW_DAYS = 60;
const MIN_SHELF_LIFE_AT_ARRIVAL_DAYS = 7;
const QUANTITY_EPSILON = 1e-9;
const DAY_MS = 24 * 60 * 60 * 1000;

interface DemandForecast {
  movingAverage: number;
  weightedMovingAverage: number;
  selected: number;
  history: ConsumptionPoint[];
}

interface TransferCandidate {
  source: InventoryRecord;
  destination: InventoryRecord;
  route: TransportRoute;
  requiredUnits: number;
  maximumUnits: number;
  shortagePreventionScore: number;
  feasibilityScore: number;
  expiryPriorityScore: number;
  rankScore: number;
}

function keyFor(facilityId: string, medicineId: string): string {
  return `${facilityId}:${medicineId}`;
}

let cachedMidnightMs: number | null = null;
const cachedDayStrings = new Map<number, string>();

function utcDay(now: Date, offset = 0): string {
  const midnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (cachedMidnightMs !== midnightMs) {
    cachedMidnightMs = midnightMs;
    cachedDayStrings.clear();
  }
  let value = cachedDayStrings.get(offset);
  if (value === undefined) {
    value = new Date(midnightMs + offset * DAY_MS).toISOString().slice(0, 10);
    if (offset >= -365 && offset <= 4000) cachedDayStrings.set(offset, value);
  }
  return value;
}

function daysUntil(date: string, now: Date): number {
  const dateMs = new Date(`${date}T00:00:00.000Z`).getTime();
  const todayMs = new Date(`${utcDay(now)}T00:00:00.000Z`).getTime();
  return Math.ceil((dateMs - todayMs) / DAY_MS);
}

function rounded(value: number, decimals = 2): number {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}

function consumeLots(lots: Array<{ expiryDate: string; remaining: number }>, units: number): void {
  lots.sort((left, right) => left.expiryDate.localeCompare(right.expiryDate));
  let remainingToConsume = units;
  for (const lot of lots) {
    const consumed = Math.min(lot.remaining, remainingToConsume);
    lot.remaining -= consumed;
    remainingToConsume -= consumed;
    if (remainingToConsume <= 0) break;
  }
}

function projectedStockAtDays(
  record: InventoryRecord,
  days: number,
  dailyDemand: number,
  now: Date
): number {
  const wholeDays = Math.floor(days);
  const partialDay = days - wholeDays;
  const lots = record.batches.map((batch) => ({
    expiryDate: batch.expiryDate,
    remaining: batch.quantity
  }));

  for (let offset = 0; offset <= wholeDays; offset += 1) {
    const currentDay = utcDay(now, offset);
    for (let index = lots.length - 1; index >= 0; index -= 1) {
      if (lots[index].expiryDate <= currentDay) lots.splice(index, 1);
    }
    const demandForDay = offset < wholeDays ? dailyDemand : dailyDemand * partialDay;
    if (demandForDay > 0) consumeLots(lots, demandForDay);
  }

  return Math.max(0, lots.reduce((total, lot) => total + lot.remaining, 0));
}

export function calculateCurrentUsableStock(record: InventoryRecord, dailyDemand: number, now: Date): number {
  return projectedStockAtDays(record, 0, dailyDemand, now);
}

function estimateStockoutDays(record: InventoryRecord, dailyDemand: number, now: Date): number | null {
  if (dailyDemand <= 0) return null;

  const lots = record.batches.map((batch) => ({
    expiryDate: batch.expiryDate,
    remaining: batch.quantity
  }));

  for (let day = 0; day <= 3650; day += 1) {
    const currentDay = utcDay(now, day);
    for (let index = lots.length - 1; index >= 0; index -= 1) {
      if (lots[index].expiryDate <= currentDay) lots.splice(index, 1);
    }
    const usableUnits = lots.reduce((total, lot) => total + lot.remaining, 0);
    if (usableUnits <= 0) return day;
    if (usableUnits <= dailyDemand) return day + usableUnits / dailyDemand;
    consumeLots(lots, dailyDemand);
  }

  return null;
}

export function calculateDemandForecast(records: ConsumptionRecord[]): DemandForecast {
  const history = [...records].sort((left, right) => left.date.localeCompare(right.date)).slice(-HISTORY_WINDOW_DAYS);
  if (history.length === 0) {
    return { movingAverage: 0, weightedMovingAverage: 0, selected: 0, history: [] };
  }

  const total = history.reduce((sum, record) => sum + record.units, 0);
  const movingAverage = total / history.length;
  let weightedTotal = 0;
  let weightTotal = 0;
  history.forEach((record, index) => {
    const weight = index + 1;
    weightedTotal += record.units * weight;
    weightTotal += weight;
  });
  const weightedMovingAverage = weightedTotal / weightTotal;

  return {
    movingAverage: rounded(movingAverage, 4),
    weightedMovingAverage: rounded(weightedMovingAverage, 4),
    selected: rounded(weightedMovingAverage, 4),
    history: history.map(({ date, units }) => ({ date, units }))
  };
}

function forecastSeries(demand: number, now: Date): ForecastPoint[] {
  return Array.from({ length: FORECAST_HORIZON_DAYS }, (_, index) => ({
    date: utcDay(now, index + 1),
    units: rounded(demand)
  }));
}

function expiryRiskLevel(daysRemaining: number, quantity: number, unitsAtRisk: number): BatchExpiryAssessment["riskLevel"] {
  if (quantity <= 0 || unitsAtRisk <= 0) return "low";
  if (daysRemaining <= 0 || daysRemaining <= 7) return "critical";
  const atRiskFraction = unitsAtRisk / quantity;
  if (daysRemaining <= 30 || atRiskFraction >= 0.5) return "high";
  if (daysRemaining <= 60 || atRiskFraction >= 0.2) return "medium";
  return "low";
}

export function calculateBatchExpiryAssessments(
  record: InventoryRecord,
  dailyDemand: number,
  now: Date,
  availableFromDays: ReadonlyMap<string, number> = new Map()
): BatchExpiryAssessment[] {
  const orderedBatches = [...record.batches].sort((left, right) =>
    left.expiryDate.localeCompare(right.expiryDate) || left.id.localeCompare(right.id)
  );
  const remainingByBatch = new Map(orderedBatches.map((batch) => [batch.id, batch.quantity]));
  const activeBatches = new Set<string>();
  const outcomes = new Map<string, BatchExpiryAssessment>();
  const maxDays = Math.max(0, ...orderedBatches.map((batch) => daysUntil(batch.expiryDate, now)));

  for (let offset = 0; offset <= maxDays; offset += 1) {
    const currentDay = utcDay(now, offset);
    for (const batch of orderedBatches) {
      if ((availableFromDays.get(batch.id) ?? 0) <= offset) activeBatches.add(batch.id);
      if (batch.expiryDate > currentDay || outcomes.has(batch.id)) continue;
      const remaining = activeBatches.has(batch.id) ? remainingByBatch.get(batch.id) ?? 0 : batch.quantity;
      const nonNegativeRemaining = Math.max(0, remaining);
      const unitsAtRisk = nonNegativeRemaining <= QUANTITY_EPSILON
        ? 0
        : Math.min(batch.quantity, Math.ceil(nonNegativeRemaining - QUANTITY_EPSILON));
      const daysRemaining = daysUntil(batch.expiryDate, now);
      outcomes.set(batch.id, {
        inventoryId: record.id,
        batchId: batch.id,
        facilityId: record.facilityId,
        facilityName: record.facilityName,
        medicineId: record.medicineId,
        medicineName: record.medicineName,
        currentQuantity: batch.quantity,
        expiryDate: batch.expiryDate,
        daysRemaining,
        forecastDailyDemand: rounded(dailyDemand),
        expectedConsumptionBeforeExpiry: rounded(Math.max(0, batch.quantity - remaining)),
        unitsAtRisk,
        riskLevel: expiryRiskLevel(daysRemaining, batch.quantity, unitsAtRisk)
      });
      remainingByBatch.delete(batch.id);
      activeBatches.delete(batch.id);
    }

    if (offset === maxDays || dailyDemand <= 0) continue;
    let remainingDemand = dailyDemand;
    for (const batch of orderedBatches) {
      if (!activeBatches.has(batch.id) || batch.expiryDate <= currentDay || remainingDemand <= 0) continue;
      const available = remainingByBatch.get(batch.id) ?? 0;
      const consumed = Math.min(available, remainingDemand);
      remainingByBatch.set(batch.id, available - consumed);
      remainingDemand -= consumed;
    }
  }

  return orderedBatches.flatMap((batch) => {
    const outcome = outcomes.get(batch.id);
    return outcome ? [outcome] : [];
  });
}

function makeAssessment(
  record: InventoryRecord,
  history: ConsumptionRecord[],
  now: Date,
  precomputedForecast?: DemandForecast,
  precomputedBatchAssessments?: BatchExpiryAssessment[]
): InventoryAssessment {
  const forecast = precomputedForecast ?? calculateDemandForecast(history);
  const demand = forecast.selected;
  const daysToStockout = estimateStockoutDays(record, demand, now);
  const availableNow = projectedStockAtDays(record, 0, demand, now);
  const safetyStockUnits = Math.ceil(demand * record.safetyStockDays);
  const reorderPointUnits = Math.ceil(demand * (record.leadTimeDays + record.safetyStockDays));
  const stockoutRisk = daysToStockout !== null && daysToStockout <= record.leadTimeDays;
  const expiryUnits = (precomputedBatchAssessments ?? calculateBatchExpiryAssessments(record, demand, now))
    .reduce((sum, batch) => sum + batch.unitsAtRisk, 0);
  const expiryRisk = expiryUnits > 0;
  const daysOfSupply = daysToStockout === null ? null : rounded(daysToStockout);
  const riskScore = daysToStockout === null
    ? 0
    : Math.round(Math.max(0, Math.min(100, (1 - daysToStockout / (record.leadTimeDays + record.safetyStockDays)) * 100)));
  const status = stockoutRisk
    ? "stockout-risk"
    : expiryRisk
      ? "expiry-risk"
      : availableNow < reorderPointUnits
        ? "reorder-due"
        : "healthy";
  const nearestExpiryDate = record.batches
    .filter((batch) => batch.expiryDate > utcDay(now))
    .map((batch) => batch.expiryDate)
    .sort()[0] ?? null;
  const explanation = demand === 0
    ? `No consumption was recorded in the recent forecast window; no stockout date is projected. ${record.batches.length} inventory batch(es) are checked for expiry.`
    : `The 28-day moving average is ${rounded(forecast.movingAverage)} units/day and the recency-weighted average is ${rounded(forecast.weightedMovingAverage)}. Using the weighted rate, stockout is projected in ${daysToStockout === null ? "more than 10 years" : `${rounded(daysToStockout)} days`}; reorder point is ${reorderPointUnits} units (${record.leadTimeDays} lead-time days plus ${record.safetyStockDays} safety-stock days).`;

  return {
    inventoryId: record.id,
    facilityId: record.facilityId,
    medicineId: record.medicineId,
    medicineName: record.medicineName,
    facilityName: record.facilityName,
    onHandUnits: record.onHandUnits,
    movingAverageDailyDemand: rounded(forecast.movingAverage),
    weightedAverageDailyDemand: rounded(forecast.weightedMovingAverage),
    forecastDailyDemand: rounded(demand),
    daysOfSupply,
    predictedDaysToStockout: daysToStockout === null ? null : rounded(daysToStockout),
    predictedStockoutDate: daysToStockout === null ? null : utcDay(now, Math.ceil(daysToStockout)),
    safetyStockUnits,
    reorderPointUnits,
    shortageUnits: Math.max(0, Math.ceil(reorderPointUnits - availableNow)),
    transferableSurplusUnits: Math.max(0, Math.floor(availableNow - safetyStockUnits)),
    expiryRiskUnits: expiryUnits,
    nearestExpiryDate,
    stockoutRisk,
    riskScore,
    status,
    explanation,
    history: forecast.history,
    forecast: forecastSeries(demand, now)
  };
}

function scoreExpiryPriority(
  allocations: TransferBatchAllocation[],
  totalUnits: number
): number {
  if (totalUnits <= 0) return 0;
  const priorityTotal = allocations.reduce((sum, allocation) => {
    const urgency = Math.max(0, Math.min(100, (1 - allocation.shelfLifeAtArrivalDays / 90) * 100));
    return sum + urgency * allocation.units;
  }, 0);
  return Math.round(priorityTotal / totalUnits);
}

function allocateBatches(
  source: InventoryRecord,
  units: number,
  routeDays: number,
  now: Date,
  remainingByBatch: Map<string, number>
): TransferBatchAllocation[] {
  let remaining = units;
  const allocations: TransferBatchAllocation[] = [];
  const eligible = [...source.batches]
    .filter((batch) => daysUntil(batch.expiryDate, now) > routeDays + MIN_SHELF_LIFE_AT_ARRIVAL_DAYS)
    .sort((left, right) => left.expiryDate.localeCompare(right.expiryDate));

  for (const batch of eligible) {
    const available = remainingByBatch.get(batch.id) ?? batch.quantity;
    const allocated = Math.min(available, remaining);
    if (allocated <= 0) continue;
    const shelfLifeAtArrivalDays = daysUntil(batch.expiryDate, now) - routeDays;
    allocations.push({ batchId: batch.id, units: allocated, expiryDate: batch.expiryDate, shelfLifeAtArrivalDays });
    remainingByBatch.set(batch.id, available - allocated);
    remaining -= allocated;
    if (remaining <= 0) break;
  }
  return allocations;
}

function buildCandidates(
  data: SyntheticSupplyData,
  forecasts: ReadonlyMap<string, DemandForecast>,
  assessments: ReadonlyMap<string, InventoryAssessment>,
  routesByPair: ReadonlyMap<string, TransportRoute>,
  now: Date
): TransferCandidate[] {
  const candidates: TransferCandidate[] = [];

  for (const destination of data.inventory) {
    const destinationAssessment = assessments.get(destination.id);
    if (!destinationAssessment || destinationAssessment.predictedDaysToStockout === null) continue;
    const destinationDemand = forecasts.get(keyFor(destination.facilityId, destination.medicineId))?.selected ?? 0;

    for (const source of data.inventory) {
      if (source.medicineId !== destination.medicineId || source.facilityId === destination.facilityId) continue;
      const route = routesByPair.get(keyFor(source.facilityId, destination.facilityId));
      if (!route?.available || !route.supportedStorageTypes.includes(source.storageType)) continue;
      if (route.durationDays >= destinationAssessment.predictedDaysToStockout) continue;

      const sourceDemand = forecasts.get(keyFor(source.facilityId, source.medicineId))?.selected ?? 0;
      const destinationArrivalStock = projectedStockAtDays(destination, route.durationDays, destinationDemand, now);
      const requiredUnits = Math.max(0, Math.ceil(destinationAssessment.reorderPointUnits - destinationArrivalStock));
      if (requiredUnits <= 0) continue;

      const donorSafetyStock = Math.ceil(sourceDemand * source.safetyStockDays);
      const donorNow = projectedStockAtDays(source, 0, sourceDemand, now);
      const donorAtArrival = projectedStockAtDays(source, route.durationDays, sourceDemand, now);
      const donorCapacity = Math.max(0, Math.floor(Math.min(donorNow, donorAtArrival) - donorSafetyStock));
      const eligibleBatchUnits = source.batches
        .filter((batch) => daysUntil(batch.expiryDate, now) > route.durationDays + MIN_SHELF_LIFE_AT_ARRIVAL_DAYS)
        .reduce((sum, batch) => sum + batch.quantity, 0);
      const maximumUnits = Math.min(donorCapacity, eligibleBatchUnits, route.capacityUnits);
      const packRoundedMaximum = Math.floor(maximumUnits / source.packSize) * source.packSize;
      const plannedUnits = Math.min(
        Math.ceil(requiredUnits / source.packSize) * source.packSize,
        packRoundedMaximum
      );
      if (plannedUnits <= 0) continue;

      const candidateAllocations = allocateBatches(
        source,
        plannedUnits,
        route.durationDays,
        now,
        new Map(source.batches.map((batch) => [batch.id, batch.quantity]))
      );
      const shortagePreventionScore = Math.round(Math.min(100, plannedUnits / requiredUnits * 100));
      const feasibilityScore = Math.round(Math.max(0, Math.min(100,
        (1 - route.durationDays / destinationAssessment.predictedDaysToStockout) * 100
      )));
      const expiryPriorityScore = scoreExpiryPriority(candidateAllocations, plannedUnits);

      candidates.push({
        source,
        destination,
        route,
        requiredUnits,
        maximumUnits: plannedUnits,
        shortagePreventionScore,
        feasibilityScore,
        expiryPriorityScore,
        rankScore: Math.round(shortagePreventionScore * 0.45 + feasibilityScore * 0.25 + expiryPriorityScore * 0.3)
      });
    }
  }

  return candidates.sort((left, right) =>
    right.rankScore - left.rankScore
    || left.route.durationDays - right.route.durationDays
    || left.destination.facilityName.localeCompare(right.destination.facilityName)
  );
}

function proposeTransfers(
  data: SyntheticSupplyData,
  forecasts: ReadonlyMap<string, DemandForecast>,
  assessments: ReadonlyMap<string, InventoryAssessment>,
  routesByPair: ReadonlyMap<string, TransportRoute>,
  now: Date
): TransferProposal[] {
  const candidates = buildCandidates(data, forecasts, assessments, routesByPair, now);
  const remainingByBatch = new Map<string, number>();
  const outboundByInventory = new Map<string, number>();
  const inboundByInventory = new Map<string, number>();
  for (const record of data.inventory) {
    for (const batch of record.batches) remainingByBatch.set(batch.id, batch.quantity);
  }

  const proposals: TransferProposal[] = [];
  for (const candidate of candidates) {
    const sourceAssessment = assessments.get(candidate.source.id);
    const destinationAssessment = assessments.get(candidate.destination.id);
    if (!sourceAssessment || !destinationAssessment) continue;

    const alreadySent = outboundByInventory.get(candidate.source.id) ?? 0;
    const alreadyInbound = inboundByInventory.get(candidate.destination.id) ?? 0;
    const destinationDemand = destinationAssessment.forecastDailyDemand;
    const sourceDemand = sourceAssessment.forecastDailyDemand;
    const destinationAtArrival = projectedStockAtDays(
      candidate.destination,
      candidate.route.durationDays,
      destinationDemand,
      now
    ) + alreadyInbound;
    const neededAtArrival = Math.max(0, Math.ceil(destinationAssessment.reorderPointUnits - destinationAtArrival));
    if (neededAtArrival <= 0) continue;

    const donorSafety = sourceAssessment.safetyStockUnits;
    const donorAtArrival = projectedStockAtDays(
      candidate.source,
      candidate.route.durationDays,
      sourceDemand,
      now
    ) - alreadySent;
    const donorNow = projectedStockAtDays(candidate.source, 0, sourceDemand, now) - alreadySent;
    const donorCapacity = Math.max(0, Math.floor(Math.min(donorAtArrival, donorNow) - donorSafety));
    const eligibleBatchCapacity = candidate.source.batches
      .filter((batch) => daysUntil(batch.expiryDate, now) > candidate.route.durationDays + MIN_SHELF_LIFE_AT_ARRIVAL_DAYS)
      .reduce((sum, batch) => sum + (remainingByBatch.get(batch.id) ?? 0), 0);
    const possibleUnits = Math.min(
      neededAtArrival,
      candidate.route.capacityUnits,
      donorCapacity,
      eligibleBatchCapacity
    );
    const units = Math.floor(possibleUnits / candidate.source.packSize) * candidate.source.packSize;
    if (units <= 0) continue;

    const batchAllocations = allocateBatches(
      candidate.source,
      units,
      candidate.route.durationDays,
      now,
      remainingByBatch
    );
    const allocatedUnits = batchAllocations.reduce((sum, item) => sum + item.units, 0);
    if (allocatedUnits !== units) continue;

    const donorProjectedAfterTransferUnits = Math.floor(donorAtArrival - units);
    if (donorProjectedAfterTransferUnits < donorSafety) continue;
    const shortagePreventionScore = Math.round(Math.min(100, units / neededAtArrival * 100));
    const recipientStockoutDays = destinationAssessment.predictedDaysToStockout ?? 0;
    const feasibilityScore = Math.round(Math.max(0, Math.min(100,
      (1 - candidate.route.durationDays / recipientStockoutDays) * 100
    )));
    const expiryPriorityScore = scoreExpiryPriority(batchAllocations, units);
    const rankScore = Math.round(shortagePreventionScore * 0.45 + feasibilityScore * 0.25 + expiryPriorityScore * 0.3);
    const arrivalDate = utcDay(now, candidate.route.durationDays);
    const nearExpiryUnits = batchAllocations
      .filter((allocation) => allocation.shelfLifeAtArrivalDays <= 30)
      .reduce((sum, allocation) => sum + allocation.units, 0);
    const soonestShelfLife = Math.min(...batchAllocations.map((allocation) => allocation.shelfLifeAtArrivalDays));
    const explanation = `${candidate.destination.facilityName} is forecast to stock out in ${rounded(recipientStockoutDays)} days. This ${units}-unit transfer arrives in ${candidate.route.durationDays} days, prevents ${shortagePreventionScore}% of its reorder-point gap, and leaves ${candidate.source.facilityName} with about ${donorProjectedAfterTransferUnits} units versus its ${donorSafety}-unit safety stock. ${nearExpiryUnits} transferred unit(s) expire within 30 days after arrival; the shortest remaining shelf life is ${soonestShelfLife} days.`;

    proposals.push({
      id: `${candidate.source.id}-to-${candidate.destination.id}`,
      rank: 0,
      medicineId: candidate.source.medicineId,
      medicineName: candidate.source.medicineName,
      fromFacilityId: candidate.source.facilityId,
      fromFacility: candidate.source.facilityName,
      toFacilityId: candidate.destination.facilityId,
      toFacility: candidate.destination.facilityName,
      units,
      routeDurationDays: candidate.route.durationDays,
      arrivalDate,
      donorProjectedAfterTransferUnits,
      donorSafetyStockUnits: donorSafety,
      shortagePreventionScore,
      feasibilityScore,
      expiryPriorityScore,
      rankScore,
      batchAllocations,
      explanation
    });

    outboundByInventory.set(candidate.source.id, alreadySent + units);
    inboundByInventory.set(candidate.destination.id, alreadyInbound + units);
  }

  proposals.sort((left, right) => right.rankScore - left.rankScore || left.rank - right.rank);
  return proposals.map((proposal, index) => ({ ...proposal, rank: index + 1 }));
}

function assessTransferExpiryImpact(
  transfers: TransferProposal[],
  data: SyntheticSupplyData,
  forecasts: ReadonlyMap<string, DemandForecast>,
  inventoryByPair: ReadonlyMap<string, InventoryRecord>,
  routesByPair: ReadonlyMap<string, TransportRoute>,
  batchExpiryAssessments: BatchExpiryAssessment[],
  now: Date
): TransferExpiryCheck[] {
  const baselineRiskByInventory = new Map<string, number>();
  for (const batch of batchExpiryAssessments) {
    baselineRiskByInventory.set(batch.inventoryId, (baselineRiskByInventory.get(batch.inventoryId) ?? 0) + batch.unitsAtRisk);
  }
  const totalNetworkRiskBefore = batchExpiryAssessments.reduce((sum, batch) => sum + batch.unitsAtRisk, 0);

  return transfers.flatMap((transfer) => {
    const source = inventoryByPair.get(keyFor(transfer.fromFacilityId, transfer.medicineId));
    const destination = inventoryByPair.get(keyFor(transfer.toFacilityId, transfer.medicineId));
    if (!source || !destination) return [];

    const destinationDemand = forecasts.get(keyFor(destination.facilityId, destination.medicineId))?.selected ?? 0;
    const incomingIds = new Set(transfer.batchAllocations.map((_, index) => `incoming-${transfer.id}-${index}`));
    const destinationWithFullTransfer: InventoryRecord = {
      ...destination,
      onHandUnits: destination.onHandUnits + transfer.units,
      batches: [
        ...destination.batches.map((batch) => ({ ...batch })),
        ...transfer.batchAllocations.map((allocation, index) => ({
          id: `incoming-${transfer.id}-${index}`,
          quantity: allocation.units,
          expiryDate: allocation.expiryDate
        }))
      ]
    };
    const fullIncomingAssessments = calculateBatchExpiryAssessments(
      destinationWithFullTransfer,
      destinationDemand,
      now,
      new Map([...incomingIds].map((id) => [id, transfer.routeDurationDays]))
    );
    const recipientConsumptionCapacity = fullIncomingAssessments
      .filter((batch) => incomingIds.has(batch.batchId))
      .reduce((sum, batch) => sum + batch.expectedConsumptionBeforeExpiry, 0);
    const route = routesByPair.get(keyFor(transfer.fromFacilityId, transfer.toFacilityId));
    const donorSafetyCapacity = Math.max(0,
      transfer.donorProjectedAfterTransferUnits + transfer.units - transfer.donorSafetyStockUnits
    );
    const allocatedBatchCapacity = transfer.batchAllocations.reduce((sum, allocation) => sum + allocation.units, 0);
    const expirySafeRecommendedUnits = Math.floor(Math.min(
      transfer.units,
      Math.floor(recipientConsumptionCapacity + QUANTITY_EPSILON),
      donorSafetyCapacity,
      allocatedBatchCapacity,
      route?.capacityUnits ?? 0
    ) / source.packSize) * source.packSize;

    let remainingRecommendation = expirySafeRecommendedUnits;
    const recommendedAllocations = transfer.batchAllocations.flatMap((allocation) => {
      const units = Math.min(allocation.units, remainingRecommendation);
      remainingRecommendation -= units;
      return units > 0 ? [{ ...allocation, units }] : [];
    });
    const allocatedByBatch = new Map<string, number>();
    recommendedAllocations.forEach((allocation) => {
      allocatedByBatch.set(allocation.batchId, (allocatedByBatch.get(allocation.batchId) ?? 0) + allocation.units);
    });
    const sourceAfter: InventoryRecord = {
      ...source,
      onHandUnits: Math.max(0, source.onHandUnits - expirySafeRecommendedUnits),
      batches: source.batches.flatMap((batch) => {
        const quantity = batch.quantity - (allocatedByBatch.get(batch.id) ?? 0);
        return quantity > 0 ? [{ ...batch, quantity }] : [];
      })
    };
    const safeIncomingIds = new Set(recommendedAllocations.map((_, index) => `safe-incoming-${transfer.id}-${index}`));
    const safeIncomingBatches = recommendedAllocations.map((allocation, index) => ({
      id: `safe-incoming-${transfer.id}-${index}`,
      quantity: allocation.units,
      expiryDate: allocation.expiryDate
    }));
    const destinationAfter: InventoryRecord = {
      ...destination,
      onHandUnits: destination.onHandUnits + expirySafeRecommendedUnits,
      batches: [...destination.batches.map((batch) => ({ ...batch })), ...safeIncomingBatches]
    };
    const recipientExpiryAfter = calculateBatchExpiryAssessments(
      destinationAfter,
      destinationDemand,
      now,
      new Map([...safeIncomingIds].map((id) => [id, transfer.routeDurationDays]))
    );
    const recipientExpectedConsumptionBeforeExpiry = recipientExpiryAfter
      .filter((batch) => safeIncomingIds.has(batch.batchId))
      .reduce((sum, batch) => sum + batch.expectedConsumptionBeforeExpiry, 0);
    const recipientRiskAfter = recipientExpiryAfter.reduce((sum, batch) => sum + batch.unitsAtRisk, 0);
    const sourceDemand = forecasts.get(keyFor(source.facilityId, source.medicineId))?.selected ?? 0;
    const sourceRiskAfter = calculateBatchExpiryAssessments(sourceAfter, sourceDemand, now)
      .reduce((sum, batch) => sum + batch.unitsAtRisk, 0);
    const networkExpiryRiskAfter = data.inventory.reduce((sum, record) => {
      if (record.id === source.id) return sum + sourceRiskAfter;
      if (record.id === destination.id) return sum + recipientRiskAfter;
      return sum + (baselineRiskByInventory.get(record.id) ?? 0);
    }, 0);
    const expiryRiskReductionUnits = totalNetworkRiskBefore - networkExpiryRiskAfter;
    const reducesNetworkExpiryRisk = expiryRiskReductionUnits > 0;
    const donorProjectedAfterTransferUnits = transfer.donorProjectedAfterTransferUnits
      + transfer.units - expirySafeRecommendedUnits;
    const explanation = reducesNetworkExpiryRisk
      ? `The stockout planner proposed ${transfer.units} units; expiry-safe quantity is ${expirySafeRecommendedUnits} after recipient demand, route capacity, eligible lots, and donor safety stock. This reduces estimated total network expiry exposure from ${totalNetworkRiskBefore} to ${networkExpiryRiskAfter} units (${expiryRiskReductionUnits} fewer). ${recipientExpectedConsumptionBeforeExpiry.toFixed(2)} units are forecast to be consumed after arrival and before expiry.`
      : `The expiry-safe quantity is ${expirySafeRecommendedUnits}; this transfer does not reduce estimated total network expiry exposure (${totalNetworkRiskBefore} units before, ${networkExpiryRiskAfter} after) and is not recommended as an expiry action.`;

    return [{
      transferId: transfer.id,
      medicineId: transfer.medicineId,
      medicineName: transfer.medicineName,
      fromFacilityId: transfer.fromFacilityId,
      fromFacility: transfer.fromFacility,
      toFacilityId: transfer.toFacilityId,
      toFacility: transfer.toFacility,
      plannerTransferUnits: transfer.units,
      expirySafeRecommendedUnits,
      routeDurationDays: transfer.routeDurationDays,
      recipientExpectedConsumptionBeforeExpiryUnits: rounded(recipientExpectedConsumptionBeforeExpiry),
      donorProjectedAfterTransferUnits,
      donorSafetyStockUnits: transfer.donorSafetyStockUnits,
      networkExpiryRiskBeforeUnits: totalNetworkRiskBefore,
      networkExpiryRiskAfterUnits: networkExpiryRiskAfter,
      expiryRiskReductionUnits,
      reducesNetworkExpiryRisk,
      batchAllocations: recommendedAllocations,
      explanation
    }];
  });
}

export function createSupplyPlan(data: SyntheticSupplyData, now = new Date()): SupplyPlan {
  const histories = new Map<string, ConsumptionRecord[]>();
  const historyDateSet = new Set<string>();
  for (const observation of data.consumption) {
    historyDateSet.add(observation.date);
    const key = keyFor(observation.facilityId, observation.medicineId);
    let history = histories.get(key);
    if (!history) {
      history = [];
      histories.set(key, history);
    }
    history.push(observation);
  }

  const forecasts = new Map<string, DemandForecast>();
  for (const [key, history] of histories) {
    forecasts.set(key, calculateDemandForecast(history));
  }

  const inventoryById = new Map<string, InventoryRecord>();
  const inventoryByPair = new Map<string, InventoryRecord>();
  for (const record of data.inventory) {
    inventoryById.set(record.id, record);
    inventoryByPair.set(keyFor(record.facilityId, record.medicineId), record);
  }

  const routesByPair = new Map<string, TransportRoute>();
  for (const route of data.routes) {
    routesByPair.set(keyFor(route.fromFacilityId, route.toFacilityId), route);
  }

  const batchExpiryByInventory = new Map<string, BatchExpiryAssessment[]>();
  const batchExpiryAssessments: BatchExpiryAssessment[] = [];
  for (const record of data.inventory) {
    const key = keyFor(record.facilityId, record.medicineId);
    const items = calculateBatchExpiryAssessments(record, forecasts.get(key)?.selected ?? 0, now);
    batchExpiryByInventory.set(record.id, items);
    batchExpiryAssessments.push(...items);
  }

  const assessmentsArray = data.inventory.map((record) => {
    const key = keyFor(record.facilityId, record.medicineId);
    return makeAssessment(record, histories.get(key) ?? [], now, forecasts.get(key), batchExpiryByInventory.get(record.id));
  });
  const assessments = new Map(assessmentsArray.map((assessment) => [assessment.inventoryId, assessment]));
  const transfers = proposeTransfers(data, forecasts, assessments, routesByPair, now);
  const transferExpiryChecks = assessTransferExpiryImpact(
    transfers,
    data,
    forecasts,
    inventoryByPair,
    routesByPair,
    batchExpiryAssessments,
    now
  );
  const expiryTransferOpportunities: ExpiryTransferOpportunity[] = transferExpiryChecks
    .filter((check) => check.reducesNetworkExpiryRisk && check.expirySafeRecommendedUnits > 0)
    .sort((left, right) => right.expiryRiskReductionUnits - left.expiryRiskReductionUnits
      || left.routeDurationDays - right.routeDurationDays)
    .map((check, index) => ({ ...check, units: check.expirySafeRecommendedUnits, rank: index + 1 }));
  const inboundByInventory = new Map<string, number>();
  const outboundByInventory = new Map<string, number>();

  for (const transfer of transfers) {
    const destination = inventoryById.get(`inventory-${transfer.toFacilityId}-${transfer.medicineId}`);
    const source = inventoryById.get(`inventory-${transfer.fromFacilityId}-${transfer.medicineId}`);
    if (destination) inboundByInventory.set(destination.id, (inboundByInventory.get(destination.id) ?? 0) + transfer.units);
    if (source) outboundByInventory.set(source.id, (outboundByInventory.get(source.id) ?? 0) + transfer.units);
  }

  const procurement: ProcurementRecommendation[] = data.inventory.flatMap((record) => {
    const assessment = assessments.get(record.id);
    if (!assessment) return [];
    const inbound = inboundByInventory.get(record.id) ?? 0;
    const outbound = outboundByInventory.get(record.id) ?? 0;
    const usableStock = projectedStockAtDays(record, 0, assessment.forecastDailyDemand, now);
    const units = Math.max(0, Math.ceil(assessment.reorderPointUnits - usableStock - inbound + outbound));
    if (units === 0) return [];
    return [{
      medicineId: record.medicineId,
      medicineName: record.medicineName,
      facilityName: record.facilityName,
      units,
      estimatedCost: rounded(units * record.unitCost),
      rationale: `Based on the 28-day weighted demand forecast, ${record.leadTimeDays}-day supplier lead time, ${record.safetyStockDays}-day safety buffer, and proposed network transfers.`
    }];
  });

  const historyDays = historyDateSet.size;

  return {
    generatedAt: now.toISOString(),
    mode: "simulated",
    historyDays,
    historyRecordCount: data.consumption.length,
    facilities: data.facilities,
    medicines: data.medicines,
    assessments: assessmentsArray,
    batchExpiryAssessments,
    transfers,
    transferExpiryChecks,
    expiryTransferOpportunities,
    procurement
  };
}