import type {
  DecisionBrief,
  DecisionEvidence,
  DecisionPriority,
  ProcurementIntelligenceItem,
  SupplyPlan
} from "@medsupply/contracts";

export interface DecisionBriefOptions {
  procurementIntelligence?: ProcurementIntelligenceItem[];
  crisisSummary?: string;
}

function withCrisisContext(problem: string, crisisSummary?: string): string {
  return crisisSummary ? `Simulated crisis (${crisisSummary}): ${problem}` : problem;
}

function findAssessment(plan: SupplyPlan, facilityId: string, medicineId: string) {
  return plan.assessments.find((item) => item.facilityId === facilityId && item.medicineId === medicineId);
}

function stockoutPriority(days: number | null): DecisionPriority {
  if (days !== null && days <= 3) return "urgent";
  if (days !== null && days <= 7) return "high";
  return "watch";
}

function evidence(label: string, value: string): DecisionEvidence {
  return { label, value };
}

function capitalizeFirst(value: string): string {
  return value.length > 0 ? `${value[0].toUpperCase()}${value.slice(1)}` : value;
}

function baselineStockoutDecision(
  plan: SupplyPlan,
  procurementIntelligence?: ProcurementIntelligenceItem[],
  crisisSummary?: string
): DecisionBrief | null {
  const assessment = [...plan.assessments]
    .filter((item) => item.stockoutRisk || item.shortageUnits > 0)
    .sort((left, right) => (left.predictedDaysToStockout ?? Infinity) - (right.predictedDaysToStockout ?? Infinity))[0];
  if (!assessment) return null;

  const transfer = plan.transfers.find((item) =>
    item.medicineId === assessment.medicineId && item.toFacilityId === assessment.facilityId
  );
  const procurement = plan.procurement.find((item) =>
    item.medicineId === assessment.medicineId && item.facilityName === assessment.facilityName
  );
  const intel = procurementIntelligence?.find((item) => item.inventoryId === assessment.inventoryId);
  const donor = transfer ? findAssessment(plan, transfer.fromFacilityId, transfer.medicineId) : undefined;
  const stockoutDays = assessment.predictedDaysToStockout;
  const actionParts: string[] = [];
  if (transfer) actionParts.push(`transfer ${transfer.units} units from ${transfer.fromFacility} to ${transfer.toFacility}`);
  if (intel?.status === "purchase" && intel.selectedSupplier) {
    actionParts.push(`procure ${intel.recommendedPurchaseUnits} units from ${intel.selectedSupplier.supplierName} (${intel.selectedSupplier.leadTimeDays}d lead)`);
  } else if (intel?.status === "confirmed-incoming") {
    actionParts.push(`monitor ${intel.confirmedIncomingUnits} confirmed incoming units`);
  } else if (procurement && (!intel || intel.status !== "transfer-preferred")) {
    actionParts.push(`procure the planner-calculated ${procurement.units} residual units`);
  }
  const recommendedAction = actionParts.length > 0
    ? `${capitalizeFirst(actionParts.join(" and "))}.`
    : intel?.status === "no-eligible-supplier"
      ? "Escalate this position for an approved alternate supply source; no synthetic supplier offer satisfied MOQ, availability, and expiry checks."
      : "Escalate this position for an approved alternate supply source; no feasible transfer or purchase quantity was returned by the planner.";
  const evidenceItems = [
    evidence("Current stock", `${assessment.onHandUnits} units`),
    evidence("Weighted forecast", `${assessment.forecastDailyDemand.toFixed(2)} units/day`),
    evidence("Predicted stockout", stockoutDays === null ? "No stockout date projected" : `${stockoutDays.toFixed(2)} days`),
    evidence("Safety stock", `${assessment.safetyStockUnits} units`),
    evidence("Reorder-point gap", `${assessment.shortageUnits} units`)
  ];
  if (assessment.nearestExpiryDate) evidenceItems.push(evidence("Nearest lot expiry", assessment.nearestExpiryDate));
  if (transfer) evidenceItems.push(evidence("Transfer route", `${transfer.routeDurationDays} days; ${transfer.units} units; rank ${transfer.rank}`));
  if (donor && transfer) evidenceItems.push(evidence("Donor reserve", `${transfer.donorProjectedAfterTransferUnits} projected units vs ${donor.safetyStockUnits} safety units`));
  if (intel?.confirmedIncomingUnits) evidenceItems.push(evidence("Confirmed inbound", `${intel.confirmedIncomingUnits} units`));
  if (intel?.selectedSupplier) {
    evidenceItems.push(evidence(
      "Supplier quote",
      `${intel.selectedSupplier.supplierName}; ${intel.recommendedPurchaseUnits} units; ${intel.selectedSupplier.deliveryRisk} (ETA ${intel.selectedSupplier.expectedDeliveryDate})`
    ));
  } else if (intel?.fallbackSupplier) {
    evidenceItems.push(evidence(
      "Conditional contingency",
      `${intel.fallbackSupplier.supplierName}; ${intel.fallbackSupplier.purchaseQuantity} units if transfer fails`
    ));
  }

  const whyThisAction = transfer && donor
    ? `${transfer.fromFacility} is selected because the planner found a compatible route arriving in ${transfer.routeDurationDays} days and the donor remains above its safety stock (${transfer.donorProjectedAfterTransferUnits} vs ${donor.safetyStockUnits} units).${intel?.selectedSupplier ? ` Procurement intelligence recommends ${intel.recommendedPurchaseUnits} residual units from ${intel.selectedSupplier.supplierName}.` : procurement ? ` Procurement adds only the separately calculated ${procurement.units}-unit residual.` : ""}`
    : intel?.selectedSupplier
      ? `No feasible transfer was returned for this receiver; ${intel.selectedSupplier.supplierName} ranked #1 for the ${intel.recommendedPurchaseUnits}-unit lead-time-adjusted requirement (${intel.selectedSupplier.deliveryRisk}).`
      : procurement
        ? `No feasible transfer was returned for this receiver; the ${procurement.units}-unit purchase is the planner's remaining requirement after its available stock and transfer calculations.`
        : "The planner returned no feasible route or eligible supplier quantity; do not treat this as a resolved shortage.";
  const expectedImpact = transfer
    ? `The planner estimates ${transfer.shortagePreventionScore}% of the receiver's arrival-time reorder-point gap is covered. Arrival is ${transfer.routeDurationDays} days against a ${stockoutDays === null ? "unprojected" : `${stockoutDays.toFixed(2)}-day`} stockout projection. This is an estimate, not a guaranteed outcome.`
    : intel?.selectedSupplier
      ? `If delivered on ${intel.selectedSupplier.expectedDeliveryDate}, ${intel.recommendedPurchaseUnits} units address the supplier-adjusted reorder requirement (${intel.selectedSupplier.deliveryRisk} vs stockout projection). Receipt timing and demand can change the result.`
      : procurement
        ? `The ${procurement.units}-unit purchase is the calculated residual needed to approach the ${assessment.reorderPointUnits}-unit reorder point. Receipt timing and demand can change the result.`
        : "No quantified improvement is available from the current plan.";
  const fallback = intel?.fallback
    ?? (transfer && procurement
      ? `If the transfer is delayed or rejected, use the displayed ${procurement.units}-unit procurement estimate and recalculate with updated stock and route status.`
      : transfer
        ? "If the transfer becomes infeasible, recalculate with current route constraints and seek an approved supplier purchase for any remaining reorder-point gap."
        : procurement
          ? "If supplier lead time increases, recalculate the scenario and check for a newly feasible network transfer."
          : "Escalate to an authorized alternate supplier or network coordinator, then rerun the planner with confirmed availability.");

  return {
    id: `stockout-${assessment.inventoryId}`,
    kind: "stockout",
    priority: stockoutPriority(stockoutDays),
    title: "Protect the highest-risk stock position",
    facilityName: assessment.facilityName,
    medicineName: assessment.medicineName,
    problem: withCrisisContext(
      `${assessment.facilityName} has ${assessment.onHandUnits} units of ${assessment.medicineName}; the current demand forecast projects stockout ${stockoutDays === null ? "at an unknown date" : `in ${stockoutDays.toFixed(2)} days`}.`,
      crisisSummary
    ),
    evidence: evidenceItems,
    recommendedAction,
    whyThisAction,
    expectedImpact,
    fallback
  };
}

function expiryDecision(plan: SupplyPlan, crisisSummary?: string): DecisionBrief | null {
  const assessment = [...plan.assessments]
    .filter((item) => item.expiryRiskUnits > 0)
    .sort((left, right) => right.expiryRiskUnits - left.expiryRiskUnits)[0];
  if (!assessment) return null;

  const transfer = plan.transfers.find((item) =>
    item.medicineId === assessment.medicineId
    && item.fromFacilityId === assessment.facilityId
    && item.batchAllocations.some((batch) => batch.expiryDate === assessment.nearestExpiryDate)
  );
  const batchAllocation = transfer?.batchAllocations.find((batch) => batch.expiryDate === assessment.nearestExpiryDate);
  const evidenceItems = [
    evidence("Expiry exposure", `${assessment.expiryRiskUnits} units projected at risk`),
    evidence("Nearest batch expiry", assessment.nearestExpiryDate ?? "No future expiry date recorded"),
    evidence("Forecast consumption", `${assessment.forecastDailyDemand.toFixed(2)} units/day`),
    evidence("Current facility stock", `${assessment.onHandUnits} units`)
  ];
  if (transfer && batchAllocation) {
    evidenceItems.push(evidence("Feasible batch route", `${transfer.fromFacility} → ${transfer.toFacility}; ${transfer.routeDurationDays} days`));
    evidenceItems.push(evidence("Allocated lot", `${batchAllocation.units} units; ${batchAllocation.shelfLifeAtArrivalDays} shelf-life days on arrival`));
  }

  return {
    id: `expiry-${assessment.inventoryId}`,
    kind: "expiry",
    priority: "watch",
    title: "Review the nearest-expiry lot",
    facilityName: assessment.facilityName,
    medicineName: assessment.medicineName,
    problem: withCrisisContext(
      `${assessment.facilityName} has ${assessment.expiryRiskUnits} ${assessment.medicineName} units projected to remain unused before their lot expiry.`,
      crisisSummary
    ),
    evidence: evidenceItems,
    recommendedAction: transfer && batchAllocation
      ? `Prioritize FEFO handling and review transfer of the planner-allocated ${batchAllocation.units} units to ${transfer.toFacility}.`
      : "Prioritize FEFO dispensing and monitor the at-risk lot; no route- and shelf-life-feasible transfer was returned for this batch.",
    whyThisAction: transfer && batchAllocation
      ? `The planner selected a route that arrives in ${transfer.routeDurationDays} days and leaves ${batchAllocation.shelfLifeAtArrivalDays} shelf-life days. The allocation comes from the lot identified by the assessment; donor safety stock and route constraints passed planner checks.`
      : `No transfer proposal includes the nearest-expiry batch, so moving it is not supported by the current route, capacity, shelf-life, and donor-reserve results.`,
    expectedImpact: transfer && batchAllocation
      ? `${batchAllocation.units} units are allocated to a receiving facility with a forecast demand of ${findAssessment(plan, transfer.toFacilityId, transfer.medicineId)?.forecastDailyDemand.toFixed(2) ?? "0.00"} units/day, creating an opportunity to use stock before expiry. This does not guarantee reduced waste.`
      : `The planner currently estimates ${assessment.expiryRiskUnits} units at risk; FEFO review may help use eligible stock first, but no waste reduction is quantified.`,
    fallback: transfer
      ? "If that route or recipient demand changes, retain the batch at the source, continue FEFO dispensing, and rerun after updating inventory and route facts."
      : "If stock cannot be consumed before expiry and no feasible transfer becomes available, follow facility policy for expiry disposition and avoid treating this exposure as confirmed waste."
  };
}

function redistributionDecision(plan: SupplyPlan, crisisSummary?: string): DecisionBrief | null {
  const transfer = plan.transfers[0];
  if (!transfer) return null;
  const donor = findAssessment(plan, transfer.fromFacilityId, transfer.medicineId);
  const receiver = findAssessment(plan, transfer.toFacilityId, transfer.medicineId);
  if (!donor || !receiver) return null;

  const alternate = plan.transfers.find((item) =>
    item.medicineId === transfer.medicineId
    && item.toFacilityId === transfer.toFacilityId
    && item.fromFacilityId !== transfer.fromFacilityId
  );
  const purchase = plan.procurement.find((item) =>
    item.medicineId === transfer.medicineId && item.facilityName === transfer.toFacility
  );

  return {
    id: `redistribution-${transfer.id}`,
    kind: "redistribution",
    priority: stockoutPriority(receiver.predictedDaysToStockout),
    title: "Rebalance stock across facilities",
    facilityName: receiver.facilityName,
    medicineName: transfer.medicineName,
    problem: withCrisisContext(
      `${receiver.facilityName} has ${receiver.onHandUnits} units and is projected to stock out ${receiver.predictedDaysToStockout === null ? "at an unknown date" : `in ${receiver.predictedDaysToStockout.toFixed(2)} days`}, while ${donor.facilityName} has transferable surplus.`,
      crisisSummary
    ),
    evidence: [
      evidence("Receiver stock / demand", `${receiver.onHandUnits} units / ${receiver.forecastDailyDemand.toFixed(2)} units/day`),
      evidence("Receiver reorder point", `${receiver.reorderPointUnits} units; ${receiver.shortageUnits} units gap before transfers`),
      evidence("Proposed transfer", `${transfer.units} units; ${transfer.routeDurationDays} transit days; rank ${transfer.rank}`),
      evidence("Donor after transfer", `${transfer.donorProjectedAfterTransferUnits} units vs ${transfer.donorSafetyStockUnits} safety units`),
      evidence("Route and lot checks", `${transfer.batchAllocations.length} allocated batch(es); shortest remaining shelf life ${Math.min(...transfer.batchAllocations.map((batch) => batch.shelfLifeAtArrivalDays))} days`)
    ],
    recommendedAction: `Review the ${transfer.units}-unit transfer from ${transfer.fromFacility} to ${transfer.toFacility}.`,
    whyThisAction: `${transfer.fromFacility} retains ${transfer.donorProjectedAfterTransferUnits} projected units against ${transfer.donorSafetyStockUnits} safety units. The ${transfer.routeDurationDays}-day route is faster than the receiver's ${receiver.predictedDaysToStockout?.toFixed(2) ?? "unprojected"}-day stockout estimate, and the planner assigned rank ${transfer.rank} with score ${transfer.rankScore}.`,
    expectedImpact: `Planner estimates this transfer covers ${transfer.shortagePreventionScore}% of the receiver's arrival-time reorder-point gap. Arrival and demand are projections, not guaranteed service outcomes.`,
    fallback: alternate
      ? `If the selected donor cannot release stock, the next planner-ranked option for this receiver is ${alternate.fromFacility} with ${alternate.units} units.`
      : purchase
        ? `If transfer is infeasible, the planner has a ${purchase.units}-unit procurement estimate for ${purchase.facilityName}.`
        : "If the route fails, rerun with updated route availability and procure any residual gap through an approved supplier."
  };
}

function procurementDecision(
  plan: SupplyPlan,
  procurementIntelligence?: ProcurementIntelligenceItem[],
  crisisSummary?: string
): DecisionBrief | null {
  if (procurementIntelligence && procurementIntelligence.length > 0) {
    const urgencyRank = { critical: 0, high: 1, moderate: 2, routine: 3 } as const;
    const prioritized = [...procurementIntelligence].sort((left, right) => {
      const leftPurchase = left.status === "purchase" || left.status === "no-eligible-supplier" ? 0 : 1;
      const rightPurchase = right.status === "purchase" || right.status === "no-eligible-supplier" ? 0 : 1;
      return leftPurchase - rightPurchase
        || urgencyRank[left.urgency] - urgencyRank[right.urgency]
        || right.recommendedPurchaseUnits - left.recommendedPurchaseUnits;
    })[0];
    if (prioritized) {
      const assessment = plan.assessments.find((item) => item.inventoryId === prioritized.inventoryId);
      const evidenceItems = [
        evidence("Usable / post-transfer stock", `${prioritized.currentUsableStockUnits} / ${prioritized.projectedPostTransferStockUnits} units`),
        evidence("Forecast demand", `${prioritized.forecastDailyDemand.toFixed(2)} units/day`),
        evidence("Safe transfer / confirmed inbound", `${prioritized.safeTransferCoverageUnits} / ${prioritized.confirmedIncomingUnits} units`),
        evidence("Planner required / recommended", `${prioritized.requiredPurchaseUnits} / ${prioritized.recommendedPurchaseUnits} units`)
      ];
      if (prioritized.selectedSupplier) {
        evidenceItems.push(evidence(
          "Selected supplier",
          `${prioritized.selectedSupplier.supplierName} (${prioritized.selectedSupplier.leadTimeDays}d lead, ${prioritized.selectedSupplier.deliveryRisk})`
        ));
      } else if (prioritized.fallbackSupplier) {
        evidenceItems.push(evidence(
          "Conditional contingency",
          `${prioritized.fallbackSupplier.supplierName} (${prioritized.fallbackSupplier.purchaseQuantity} units if transfer fails)`
        ));
      }

      const recommendedAction = prioritized.status === "purchase" && prioritized.selectedSupplier
        ? `Review procurement of ${prioritized.recommendedPurchaseUnits} ${prioritized.medicineName} units from ${prioritized.selectedSupplier.supplierName} for ${prioritized.facilityName} (ETA ${prioritized.selectedSupplier.expectedDeliveryDate}).`
        : prioritized.status === "transfer-preferred"
          ? `Rely on the ${prioritized.safeTransferCoverageUnits}-unit safe transfer for ${prioritized.medicineName} at ${prioritized.facilityName}; hold any supplier order unless the transfer fails.`
          : prioritized.status === "confirmed-incoming"
            ? `Monitor ${prioritized.confirmedIncomingUnits} confirmed incoming units of ${prioritized.medicineName} for ${prioritized.facilityName}; avoid duplicate purchasing.`
            : prioritized.status === "no-eligible-supplier"
              ? `Escalate ${prioritized.medicineName} at ${prioritized.facilityName} to an approved alternate source; no synthetic supplier offer satisfied constraints.`
              : `No immediate purchase required for ${prioritized.medicineName} at ${prioritized.facilityName}.`;

      return {
        id: `procurement-${prioritized.medicineId}-${prioritized.facilityId}`,
        kind: "procurement",
        priority: assessment?.stockoutRisk
          ? stockoutPriority(assessment.predictedDaysToStockout)
          : prioritized.urgency === "critical"
            ? "urgent"
            : prioritized.urgency === "high"
              ? "high"
              : "watch",
        title: prioritized.status === "no-eligible-supplier"
          ? "Resolve blocked supplier procurement"
          : prioritized.status === "transfer-preferred"
            ? "Prefer safe transfer over purchase"
            : "Cover the remaining reorder requirement",
        facilityName: prioritized.facilityName,
        medicineName: prioritized.medicineName,
        problem: withCrisisContext(
          `${prioritized.facilityName} has ${prioritized.currentUsableStockUnits} usable units (${prioritized.projectedPostTransferStockUnits} post-transfer) against a ${prioritized.reorderPointUnits}-unit reorder point for ${prioritized.medicineName}.`,
          crisisSummary
        ),
        evidence: evidenceItems,
        recommendedAction,
        whyThisAction: prioritized.explanation,
        expectedImpact: prioritized.selectedSupplier
          ? `${prioritized.recommendedPurchaseUnits} units from ${prioritized.selectedSupplier.supplierName} (${prioritized.selectedSupplier.deliveryRisk}, ETA ${prioritized.selectedSupplier.expectedDeliveryDate}) address the supplier-adjusted reorder requirement. Simulated catalog estimates are not real quotes.`
          : prioritized.fallbackSupplier
            ? `Safe transfer coverage avoids simultaneous ordering while keeping ${prioritized.fallbackSupplier.supplierName} (${prioritized.fallbackSupplier.purchaseQuantity} units) ready as a conditional contingency.`
            : "No synthetic supplier order is scheduled; verify stock, inbound dates, and alternate sourcing.",
        fallback: prioritized.fallback
      };
    }
  }

  const purchase = plan.procurement[0];
  if (!purchase) return null;
  const assessment = plan.assessments.find((item) =>
    item.medicineId === purchase.medicineId && item.facilityName === purchase.facilityName
  );
  if (!assessment) return null;

  const inboundUnits = plan.transfers
    .filter((item) => item.medicineId === purchase.medicineId && item.toFacilityId === assessment.facilityId)
    .reduce((sum, item) => sum + item.units, 0);
  const outboundUnits = plan.transfers
    .filter((item) => item.medicineId === purchase.medicineId && item.fromFacilityId === assessment.facilityId)
    .reduce((sum, item) => sum + item.units, 0);

  return {
    id: `procurement-${purchase.medicineId}-${assessment.facilityId}`,
    kind: "procurement",
    priority: assessment.stockoutRisk ? stockoutPriority(assessment.predictedDaysToStockout) : "watch",
    title: "Cover the remaining reorder requirement",
    facilityName: purchase.facilityName,
    medicineName: purchase.medicineName,
    problem: withCrisisContext(
      `${purchase.facilityName} remains below its reorder point for ${purchase.medicineName} after the planner's network balancing.`,
      crisisSummary
    ),
    evidence: [
      evidence("Current stock", `${assessment.onHandUnits} units`),
      evidence("Forecast demand", `${assessment.forecastDailyDemand.toFixed(2)} units/day`),
      evidence("Reorder point / gross gap", `${assessment.reorderPointUnits} / ${assessment.shortageUnits} units`),
      evidence("Proposed inbound / outbound", `${inboundUnits} / ${outboundUnits} units`),
      evidence("Calculated purchase quantity", `${purchase.units} units`)
    ],
    recommendedAction: `Review procurement of ${purchase.units} ${purchase.medicineName} units for ${purchase.facilityName}.`,
    whyThisAction: `${purchase.rationale} The quantity is generated after the planner accounts for current usable stock and its proposed inbound and outbound transfers.`,
    expectedImpact: `If received as planned, ${purchase.units} units address the planner-calculated residual toward the ${assessment.reorderPointUnits}-unit reorder point. Supplier fulfillment and future demand are not guaranteed.`,
    fallback: "If the supplier lead time changes or the order is unavailable, rerun the scenario with the updated delay and review any feasible transfer alternatives for this facility and medicine."
  };
}

export function createDecisionBriefs(plan: SupplyPlan, options?: DecisionBriefOptions): DecisionBrief[] {
  return [
    baselineStockoutDecision(plan, options?.procurementIntelligence, options?.crisisSummary),
    expiryDecision(plan, options?.crisisSummary),
    redistributionDecision(plan, options?.crisisSummary),
    procurementDecision(plan, options?.procurementIntelligence, options?.crisisSummary)
  ].filter((decision): decision is DecisionBrief => decision !== null);
}
