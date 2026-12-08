export type StorageType = "ambient" | "cold-chain";

export interface FacilityProfile {
  id: string;
  name: string;
  region: string;
}

export interface MedicineProfile {
  id: string;
  name: string;
  category: string;
  storageType: StorageType;
  packSize: number;
  unitCost: number;
}

export interface InventoryBatch {
  id: string;
  quantity: number;
  expiryDate: string;
}

export type ExpiryRiskLevel = "low" | "medium" | "high" | "critical";

export interface BatchExpiryAssessment {
  inventoryId: string;
  batchId: string;
  facilityId: string;
  facilityName: string;
  medicineId: string;
  medicineName: string;
  currentQuantity: number;
  expiryDate: string;
  daysRemaining: number;
  forecastDailyDemand: number;
  expectedConsumptionBeforeExpiry: number;
  unitsAtRisk: number;
  riskLevel: ExpiryRiskLevel;
}

export interface InventoryRecord {
  id: string;
  medicineId: string;
  medicineName: string;
  facilityId: string;
  facilityName: string;
  onHandUnits: number;
  leadTimeDays: number;
  safetyStockDays: number;
  storageType: StorageType;
  packSize: number;
  unitCost: number;
  batches: InventoryBatch[];
}

export interface ConsumptionRecord {
  facilityId: string;
  medicineId: string;
  date: string;
  units: number;
}

export interface TransportRoute {
  id: string;
  fromFacilityId: string;
  toFacilityId: string;
  durationDays: number;
  capacityUnits: number;
  supportedStorageTypes: StorageType[];
  available: boolean;
}

export interface ConfirmedIncomingTransfer {
  id: string;
  facilityId: string;
  medicineId: string;
  expectedArrivalDate: string;
  batches: InventoryBatch[];
}

export interface SyntheticSupplyData {
  facilities: FacilityProfile[];
  medicines: MedicineProfile[];
  inventory: InventoryRecord[];
  consumption: ConsumptionRecord[];
  routes: TransportRoute[];
  confirmedIncomingTransfers?: ConfirmedIncomingTransfer[];
}

export interface ConsumptionPoint {
  date: string;
  units: number;
}

export interface ForecastPoint {
  date: string;
  units: number;
}

export type InventoryStatus = "healthy" | "reorder-due" | "stockout-risk" | "expiry-risk";

export interface InventoryAssessment {
  inventoryId: string;
  facilityId: string;
  medicineId: string;
  medicineName: string;
  facilityName: string;
  onHandUnits: number;
  movingAverageDailyDemand: number;
  weightedAverageDailyDemand: number;
  forecastDailyDemand: number;
  daysOfSupply: number | null;
  predictedDaysToStockout: number | null;
  predictedStockoutDate: string | null;
  safetyStockUnits: number;
  reorderPointUnits: number;
  shortageUnits: number;
  transferableSurplusUnits: number;
  expiryRiskUnits: number;
  nearestExpiryDate: string | null;
  stockoutRisk: boolean;
  riskScore: number;
  status: InventoryStatus;
  explanation: string;
  history: ConsumptionPoint[];
  forecast: ForecastPoint[];
}

export interface TransferBatchAllocation {
  batchId: string;
  units: number;
  expiryDate: string;
  shelfLifeAtArrivalDays: number;
}

export interface TransferExpiryCheck {
  transferId: string;
  medicineId: string;
  medicineName: string;
  fromFacilityId: string;
  fromFacility: string;
  toFacilityId: string;
  toFacility: string;
  plannerTransferUnits: number;
  expirySafeRecommendedUnits: number;
  routeDurationDays: number;
  recipientExpectedConsumptionBeforeExpiryUnits: number;
  donorProjectedAfterTransferUnits: number;
  donorSafetyStockUnits: number;
  networkExpiryRiskBeforeUnits: number;
  networkExpiryRiskAfterUnits: number;
  expiryRiskReductionUnits: number;
  reducesNetworkExpiryRisk: boolean;
  batchAllocations: TransferBatchAllocation[];
  explanation: string;
}

export interface ExpiryTransferOpportunity extends TransferExpiryCheck {
  rank: number;
  units: number;
}

export interface TransferProposal {
  id: string;
  rank: number;
  medicineId: string;
  medicineName: string;
  fromFacilityId: string;
  fromFacility: string;
  toFacilityId: string;
  toFacility: string;
  units: number;
  routeDurationDays: number;
  arrivalDate: string;
  donorProjectedAfterTransferUnits: number;
  donorSafetyStockUnits: number;
  shortagePreventionScore: number;
  feasibilityScore: number;
  expiryPriorityScore: number;
  rankScore: number;
  batchAllocations: TransferBatchAllocation[];
  explanation: string;
}

export interface ProcurementRecommendation {
  medicineId: string;
  medicineName: string;
  facilityName: string;
  units: number;
  estimatedCost: number;
  rationale: string;
}

export interface SupplyPlan {
  generatedAt: string;
  mode: "simulated";
  historyDays: number;
  historyRecordCount: number;
  facilities: FacilityProfile[];
  medicines: MedicineProfile[];
  assessments: InventoryAssessment[];
  batchExpiryAssessments: BatchExpiryAssessment[];
  transfers: TransferProposal[];
  transferExpiryChecks: TransferExpiryCheck[];
  expiryTransferOpportunities: ExpiryTransferOpportunity[];
  procurement: ProcurementRecommendation[];
}

export type CrisisPercentage = 0 | 20 | 40 | 60;
export type CrisisTransportDisruption = "normal" | "delayed" | "blocked";

export interface CrisisScenario {
  demandIncreasePercent: CrisisPercentage;
  supplierDelayDays: 0 | 1 | 3 | 5 | 7;
  inventoryReductionPercent: CrisisPercentage;
  transportDisruption: CrisisTransportDisruption;
  closedFacilityId: string | null;
}

export interface CrisisMetrics {
  stockoutAlerts: number;
  atRiskMedicines: number;
  projectedShortageUnits: number;
  transferRecommendations: number;
  emergencyProcurementUnits: number;
}

export interface CrisisRisk {
  inventoryId: string;
  facilityName: string;
  medicineName: string;
  riskScore: number;
  predictedDaysToStockout: number | null;
  shortageUnits: number;
  explanation: string;
}

export interface CrisisSimulationResult {
  generatedAt: string;
  scenario: CrisisScenario;
  summary: string;
  baseline: CrisisMetrics;
  simulated: CrisisMetrics;
  simulatedPlan: SupplyPlan;
  topRisks: CrisisRisk[];
  procurementIntelligence: ProcurementIntelligenceItem[];
  decisionBriefs: DecisionBrief[];
}

export type DecisionKind = "stockout" | "expiry" | "redistribution" | "procurement";
export type DecisionPriority = "urgent" | "high" | "watch";

export interface DecisionEvidence {
  label: string;
  value: string;
}

export interface DecisionBrief {
  id: string;
  kind: DecisionKind;
  priority: DecisionPriority;
  title: string;
  facilityName: string;
  medicineName: string;
  problem: string;
  evidence: DecisionEvidence[];
  recommendedAction: string;
  whyThisAction: string;
  expectedImpact: string;
  fallback: string;
}

export interface SupplyPlanResponse extends SupplyPlan {
  datasetMode: "standard" | "competition";
  decisionBriefs: DecisionBrief[];
  forecastValidation: ForecastValidationReport;
  supplierCatalog: SupplierCatalogOffer[];
  procurementIntelligence: ProcurementIntelligenceItem[];
}

export interface SupplierCatalogOffer {
  supplierId: string;
  supplierName: string;
  medicineId: string;
  unitPrice: number;
  leadTimeDays: number;
  minimumOrderQuantity: number;
  availableUnits: number;
  reliabilityPercent: number;
  shelfLifeDays: number;
}

export type SupplierDeliveryRisk = "on-time" | "late" | "no-stockout-date";
export type ProcurementUrgency = "critical" | "high" | "moderate" | "routine";
export type ProcurementDecisionStatus = "purchase" | "transfer-preferred" | "confirmed-incoming" | "no-purchase-needed" | "no-eligible-supplier";

export interface RankedSupplierOption extends SupplierCatalogOffer {
  rank: number | null;
  purchaseQuantity: number;
  estimatedCost: number;
  expectedDeliveryDate: string;
  deliveryRisk: SupplierDeliveryRisk;
  arrivesBeforeStockout: boolean | null;
  deliverySuitabilityScore: number;
  priceScore: number;
  rankScore: number;
  eligible: boolean;
  exclusionReason: string | null;
  expiryUnitsAtRisk: number;
}

export interface ProcurementIntelligenceItem {
  inventoryId: string;
  facilityId: string;
  facilityName: string;
  medicineId: string;
  medicineName: string;
  status: ProcurementDecisionStatus;
  urgency: ProcurementUrgency;
  forecastDailyDemand: number;
  predictedDaysToStockout: number | null;
  reorderPointUnits: number;
  currentUsableStockUnits: number;
  projectedPostTransferStockUnits: number;
  safeTransferCoverageUnits: number;
  confirmedIncomingUnits: number;
  requiredPurchaseUnits: number;
  recommendedPurchaseUnits: number;
  estimatedCost: number | null;
  selectedSupplier: RankedSupplierOption | null;
  fallbackSupplier: RankedSupplierOption | null;
  supplierOptions: RankedSupplierOption[];
  explanation: string;
  fallback: string;
}

export type ForecastValidationMethod = "moving-average" | "weighted-moving-average" | "last-observation";

export interface ForecastValidationMetrics {
  method: ForecastValidationMethod;
  maeUnits: number | null;
  wapePercent: number | null;
  actualUnits: number;
  observationCount: number;
}

export interface MedicineForecastValidation {
  medicineId: string;
  medicineName: string;
  facilitySeries: number;
  trainingObservations: number;
  observationCount: number;
  evaluationStartDate: string | null;
  evaluationEndDate: string | null;
  metrics: ForecastValidationMetrics[];
}

export interface ForecastValidationReport {
  evaluationMethod: "chronological-rolling-one-step";
  dataLabel: "synthetic";
  historyStartDate: string | null;
  historyEndDate: string | null;
  trainingDays: number;
  heldOutDays: number;
  trainingObservations: number;
  observationCount: number;
  evaluationStartDate: string | null;
  evaluationEndDate: string | null;
  overall: ForecastValidationMetrics[];
  byMedicine: MedicineForecastValidation[];
}

export function calculateCrisisMetrics(plan: SupplyPlan): CrisisMetrics {
  const atRiskMedicineIds = new Set(plan.assessments
    .filter((item) => item.stockoutRisk || item.expiryRiskUnits > 0 || item.shortageUnits > 0)
    .map((item) => item.medicineId));

  return {
    stockoutAlerts: plan.assessments.filter((item) => item.stockoutRisk).length,
    atRiskMedicines: atRiskMedicineIds.size,
    projectedShortageUnits: plan.assessments.reduce((sum, item) => sum + item.shortageUnits, 0),
    transferRecommendations: plan.transfers.length,
    emergencyProcurementUnits: plan.procurement.reduce((sum, item) => sum + item.units, 0)
  };
}