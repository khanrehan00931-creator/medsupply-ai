import type { MedicineProfile, SupplierCatalogOffer } from "@medsupply/contracts";

const syntheticSuppliers = [
  { id: "northstar", name: "Northstar Medical Supply", leadDays: 3, priceFactor: 1.24, minimumOrderQuantity: 5, availableUnits: 1200, reliabilityPercent: 97, shelfLifeDays: 240 },
  { id: "civiccare", name: "CivicCare Distribution", leadDays: 5, priceFactor: 1.04, minimumOrderQuantity: 10, availableUnits: 1800, reliabilityPercent: 93, shelfLifeDays: 300 },
  { id: "community-wholesale", name: "Community Health Wholesale", leadDays: 9, priceFactor: 0.92, minimumOrderQuantity: 20, availableUnits: 3500, reliabilityPercent: 86, shelfLifeDays: 365 }
] as const;

function roundPrice(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function generateSyntheticSupplierCatalog(medicines: MedicineProfile[]): SupplierCatalogOffer[] {
  return medicines.flatMap((medicine, medicineIndex) => syntheticSuppliers.map((supplier) => ({
    supplierId: supplier.id,
    supplierName: supplier.name,
    medicineId: medicine.id,
    unitPrice: roundPrice(medicine.unitCost * supplier.priceFactor),
    leadTimeDays: supplier.leadDays + medicineIndex % 3,
    minimumOrderQuantity: Math.max(medicine.packSize, supplier.minimumOrderQuantity),
    availableUnits: supplier.availableUnits + medicineIndex * 37,
    reliabilityPercent: supplier.reliabilityPercent,
    shelfLifeDays: supplier.shelfLifeDays
  })));
}
