import type {
  ConsumptionRecord,
  FacilityProfile,
  InventoryRecord,
  MedicineProfile,
  StorageType,
  SyntheticSupplyData,
  TransportRoute
} from "@medsupply/contracts";

const HISTORY_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const FACILITY_DEMAND_FACTORS = [1, 1.3, 0.8, 0.95, 1.1];
const DAILY_VARIATION = [0.72, 0.9, 1.05, 1.14, 0.86, 1.22, 1.01];

export const facilities: FacilityProfile[] = [
  { id: "facility-a", name: "Facility A", region: "North District" },
  { id: "facility-b", name: "Facility B", region: "North District" },
  { id: "facility-c", name: "Facility C", region: "Central District" },
  { id: "facility-d", name: "Facility D", region: "East District" },
  { id: "facility-e", name: "Facility E", region: "West District" }
];

export const medicines: MedicineProfile[] = [
  { id: "medicine-x", name: "Medicine X", category: "Antibiotic", storageType: "ambient", packSize: 1, unitCost: 0.24 },
  { id: "amoxicillin-500mg", name: "Amoxicillin 500 mg", category: "Antibiotic", storageType: "ambient", packSize: 10, unitCost: 0.18 },
  { id: "paracetamol-500mg", name: "Paracetamol 500 mg", category: "Analgesic", storageType: "ambient", packSize: 10, unitCost: 0.07 },
  { id: "ors-sachets", name: "Oral rehydration salts", category: "Rehydration", storageType: "ambient", packSize: 10, unitCost: 0.12 },
  { id: "azithromycin-250mg", name: "Azithromycin 250 mg", category: "Antibiotic", storageType: "ambient", packSize: 5, unitCost: 0.31 },
  { id: "ibuprofen-200mg", name: "Ibuprofen 200 mg", category: "Analgesic", storageType: "ambient", packSize: 10, unitCost: 0.08 },
  { id: "metformin-500mg", name: "Metformin 500 mg", category: "Chronic care", storageType: "ambient", packSize: 10, unitCost: 0.09 },
  { id: "amlodipine-5mg", name: "Amlodipine 5 mg", category: "Chronic care", storageType: "ambient", packSize: 10, unitCost: 0.11 },
  { id: "artemether-lumefantrine", name: "Artemether/lumefantrine", category: "Antimalarial", storageType: "ambient", packSize: 6, unitCost: 0.45 },
  { id: "ceftriaxone-1g", name: "Ceftriaxone 1 g", category: "Antibiotic", storageType: "ambient", packSize: 1, unitCost: 0.62 },
  { id: "salbutamol-inhaler", name: "Salbutamol inhaler", category: "Respiratory", storageType: "ambient", packSize: 1, unitCost: 1.85 },
  { id: "omeprazole-20mg", name: "Omeprazole 20 mg", category: "Gastrointestinal", storageType: "ambient", packSize: 10, unitCost: 0.1 },
  { id: "ciprofloxacin-500mg", name: "Ciprofloxacin 500 mg", category: "Antibiotic", storageType: "ambient", packSize: 10, unitCost: 0.16 },
  { id: "iron-folic-acid", name: "Iron and folic acid", category: "Supplement", storageType: "ambient", packSize: 10, unitCost: 0.06 },
  { id: "regular-insulin", name: "Regular insulin 100 IU/ml", category: "Chronic care", storageType: "cold-chain", packSize: 1, unitCost: 2.4 },
  { id: "normal-saline-500ml", name: "Normal saline 500 ml", category: "Fluid", storageType: "ambient", packSize: 1, unitCost: 0.42 },
  { id: "doxycycline-100mg", name: "Doxycycline 100 mg", category: "Antibiotic", storageType: "ambient", packSize: 10, unitCost: 0.13 },
  { id: "zinc-sulfate-20mg", name: "Zinc sulfate 20 mg", category: "Supplement", storageType: "ambient", packSize: 10, unitCost: 0.05 },
  { id: "atorvastatin-20mg", name: "Atorvastatin 20 mg", category: "Chronic care", storageType: "ambient", packSize: 10, unitCost: 0.2 },
  { id: "furosemide-40mg", name: "Furosemide 40 mg", category: "Chronic care", storageType: "ambient", packSize: 10, unitCost: 0.1 }
];

const competitionFacilities = facilities.slice(0, 3);
const competitionMedicines: MedicineProfile[] = [
  medicines[0],
  { id: "medicine-y", name: "Medicine Y", category: "Competition scenario", storageType: "ambient", packSize: 1, unitCost: 0.32 },
  { id: "medicine-z", name: "Medicine Z", category: "Competition scenario", storageType: "ambient", packSize: 1, unitCost: 0.28 }
];
const competitionInventory = new Map<string, number>([
  ["facility-a:medicine-x", 5], ["facility-a:medicine-y", 80], ["facility-a:medicine-z", 20],
  ["facility-b:medicine-x", 100], ["facility-b:medicine-y", 10], ["facility-b:medicine-z", 15],
  ["facility-c:medicine-x", 20], ["facility-c:medicine-y", 15], ["facility-c:medicine-z", 120]
]);

function addDays(now: Date, days: number): string {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY_MS);
  return date.toISOString().slice(0, 10);
}

function dailyConsumption(facilityIndex: number, medicineIndex: number, dayIndex: number): number {
  if (medicineIndex === 0) {
    const competitionPatterns = [
      [1, 1, 1, 2],
      [1, 2, 2, 3],
      [0, 1, 1, 1],
      [1, 1, 2, 1],
      [1, 2, 1, 2]
    ];
    return competitionPatterns[facilityIndex][dayIndex % 4];
  }

  const expectedDemand = (2 + (medicineIndex % 6) * 1.5) * FACILITY_DEMAND_FACTORS[facilityIndex];
  const variation = DAILY_VARIATION[(dayIndex + facilityIndex + medicineIndex) % DAILY_VARIATION.length];
  return Math.max(0, Math.round(expectedDemand * variation));
}

function batchesFor(
  facilityIndex: number,
  medicineIndex: number,
  quantity: number,
  now: Date
): InventoryRecord["batches"] {
  if (quantity <= 0) return [];

  if (medicineIndex === 0 && facilityIndex === 1) {
    return [
      { id: "batch-b-medicine-x-near-expiry", quantity: 40, expiryDate: addDays(now, 16) },
      { id: "batch-b-medicine-x-long-dated", quantity: 60, expiryDate: addDays(now, 240) }
    ];
  }

  const nearExpiryUnits = Math.floor(quantity * 0.4);
  const longDatedUnits = quantity - nearExpiryUnits;
  const nearExpiryOffset = 45 + ((facilityIndex * 31 + medicineIndex * 17) % 120);
  const batches: InventoryRecord["batches"] = [];

  if (nearExpiryUnits > 0) {
    batches.push({
      id: `batch-${facilityIndex}-${medicineIndex}-a`,
      quantity: nearExpiryUnits,
      expiryDate: addDays(now, nearExpiryOffset)
    });
  }
  if (longDatedUnits > 0) {
    batches.push({
      id: `batch-${facilityIndex}-${medicineIndex}-b`,
      quantity: longDatedUnits,
      expiryDate: addDays(now, nearExpiryOffset + 180)
    });
  }
  return batches;
}

function routesForNetwork(networkFacilities: FacilityProfile[] = facilities): TransportRoute[] {
  const routes: TransportRoute[] = [];
  for (let fromIndex = 0; fromIndex < networkFacilities.length; fromIndex += 1) {
    for (let toIndex = 0; toIndex < networkFacilities.length; toIndex += 1) {
      if (fromIndex === toIndex) continue;
      const from = networkFacilities[fromIndex];
      const to = networkFacilities[toIndex];
      const supportsColdChain = (fromIndex + toIndex) % 2 === 0;
      routes.push({
        id: `route-${from.id}-${to.id}`,
        fromFacilityId: from.id,
        toFacilityId: to.id,
        durationDays: from.id === "facility-b" && to.id === "facility-a"
          ? 2
          : 1 + ((fromIndex * 2 + toIndex * 3) % 4),
        capacityUnits: 40 + ((fromIndex * 19 + toIndex * 11) % 100),
        supportedStorageTypes: supportsColdChain ? ["ambient", "cold-chain"] : ["ambient"],
        available: (fromIndex * 7 + toIndex * 11) % 13 !== 0
      });
    }
  }
  return routes;
}

function generateSupplyData(
  now: Date,
  networkFacilities: FacilityProfile[],
  networkMedicines: MedicineProfile[],
  inventoryOverrides?: ReadonlyMap<string, number>
): SyntheticSupplyData {
  const consumption: ConsumptionRecord[] = [];
  const inventory: InventoryRecord[] = [];

  for (let facilityIndex = 0; facilityIndex < networkFacilities.length; facilityIndex += 1) {
    const facility = networkFacilities[facilityIndex];
    for (let medicineIndex = 0; medicineIndex < networkMedicines.length; medicineIndex += 1) {
      const medicine = networkMedicines[medicineIndex];
      let totalUnits = 0;
      for (let dayIndex = 0; dayIndex < HISTORY_DAYS; dayIndex += 1) {
        const units = dailyConsumption(facilityIndex, medicineIndex, dayIndex);
        totalUnits += units;
        consumption.push({
          facilityId: facility.id,
          medicineId: medicine.id,
          date: addDays(now, dayIndex - (HISTORY_DAYS - 1)),
          units
        });
      }

      const averageDailyDemand = totalUnits / HISTORY_DAYS;
      const coverageDays = 8 + ((facilityIndex * 19 + medicineIndex * 13) % 43);
      let onHandUnits = Math.max(1, Math.round(averageDailyDemand * coverageDays));
      if (medicineIndex === 0 && facilityIndex === 0) onHandUnits = 5;
      if (medicineIndex === 0 && facilityIndex === 1) onHandUnits = 100;
      if (medicineIndex === 0 && facilityIndex === 2) onHandUnits = 20;
      onHandUnits = inventoryOverrides?.get(`${facility.id}:${medicine.id}`) ?? onHandUnits;

      inventory.push({
        id: `inventory-${facility.id}-${medicine.id}`,
        medicineId: medicine.id,
        medicineName: medicine.name,
        facilityId: facility.id,
        facilityName: facility.name,
        onHandUnits,
        leadTimeDays: medicineIndex === 0 ? 8 : 6 + ((facilityIndex + medicineIndex) % 13),
        safetyStockDays: 7,
        storageType: medicine.storageType as StorageType,
        packSize: medicine.packSize,
        unitCost: medicine.unitCost,
        batches: batchesFor(facilityIndex, medicineIndex, onHandUnits, now)
      });
    }
  }

  return {
    facilities: networkFacilities.map((facility) => ({ ...facility })),
    medicines: networkMedicines.map((medicine) => ({ ...medicine })),
    inventory,
    consumption,
    routes: routesForNetwork(networkFacilities),
    confirmedIncomingTransfers: []
  };
}

export function generateSyntheticData(now = new Date()): SyntheticSupplyData {
  return generateSupplyData(now, facilities, medicines);
}

export function generateCompetitionData(now = new Date()): SyntheticSupplyData {
  return generateSupplyData(now, competitionFacilities, competitionMedicines, competitionInventory);
}