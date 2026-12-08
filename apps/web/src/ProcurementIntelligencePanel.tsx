import { useState } from "react";
import type { ProcurementDecisionStatus, ProcurementIntelligenceItem, ProcurementUrgency, RankedSupplierOption } from "@medsupply/contracts";

const statusLabels: Record<ProcurementDecisionStatus, string> = {
  purchase: "Purchase recommended",
  "transfer-preferred": "Transfer preferred",
  "confirmed-incoming": "Confirmed inbound",
  "no-purchase-needed": "No purchase needed",
  "no-eligible-supplier": "No eligible supplier"
};

const urgencyRank: Record<ProcurementUrgency, number> = {
  critical: 0,
  high: 1,
  moderate: 2,
  routine: 3
};

const CRISIS_PREVIEW_LIMIT = 8;

const numberFormat = new Intl.NumberFormat("en-US");
const costFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

function formatUnits(value: number): string {
  return numberFormat.format(value);
}

function formatCost(value: number): string {
  return costFormat.format(value);
}

function formatStockout(days: number | null): string {
  return days === null ? "None projected" : `${days.toFixed(1)} days`;
}

function FallbackQuoteBox({ quote, hasActiveOrder }: { quote: RankedSupplierOption; hasActiveOrder: boolean }) {
  return (
    <div className="procurement-fallback-quote">
      <div className="procurement-fallback-quote-head">
        <span>Conditional contingency quote (if transfer fails)</span>
        <span className="procurement-conditional-pill">
          {hasActiveOrder ? "Not added to order" : "Conditional only"}
        </span>
      </div>
      <strong>
        {quote.supplierName} · {formatUnits(quote.purchaseQuantity)} units · {formatCost(quote.estimatedCost)} sim. cost
      </strong>
      <small>
        {formatCost(quote.unitPrice)} / unit · {quote.leadTimeDays}d lead · ETA {quote.expectedDeliveryDate} · MOQ {formatUnits(quote.minimumOrderQuantity)} · {quote.reliabilityPercent}% sim. reliability
      </small>
    </div>
  );
}

export function ProcurementIntelligencePanel({
  decisions,
  variant = "baseline",
  scenarioLabel
}: {
  decisions: ProcurementIntelligenceItem[];
  variant?: "baseline" | "crisis";
  scenarioLabel?: string;
}) {
  const [showAllCrisis, setShowAllCrisis] = useState(false);
  const isCrisis = variant === "crisis";
  const orderedDecisions = isCrisis
    ? [...decisions].sort((left, right) => {
        const leftAction = left.status === "purchase" || left.status === "no-eligible-supplier" ? 0 : 1;
        const rightAction = right.status === "purchase" || right.status === "no-eligible-supplier" ? 0 : 1;
        return leftAction - rightAction
          || urgencyRank[left.urgency] - urgencyRank[right.urgency]
          || right.recommendedPurchaseUnits - left.recommendedPurchaseUnits;
      })
    : decisions;
  const visibleDecisions = isCrisis && !showAllCrisis && orderedDecisions.length > CRISIS_PREVIEW_LIMIT
    ? orderedDecisions.slice(0, CRISIS_PREVIEW_LIMIT)
    : orderedDecisions;
  const purchaseCount = decisions.filter((item) => item.status === "purchase").length;
  const totalRecommendedUnits = decisions.reduce((sum, item) => sum + item.recommendedPurchaseUnits, 0);
  const totalEstimatedCost = decisions.reduce((sum, item) => sum + (item.estimatedCost ?? 0), 0);
  const sectionId = isCrisis ? "crisis-procurement" : "procurement";
  const headingId = isCrisis ? "crisis-procurement-heading" : "procurement-heading";

  return (
    <section
      className={`app-panel procurement-intelligence-panel${isCrisis ? " crisis-procurement-panel" : ""}`}
      id={sectionId}
      aria-labelledby={headingId}
    >
      <div className="app-panel-heading procurement-panel-heading">
        <div>
          <span className="app-kicker">
            {isCrisis
              ? "CRISIS SIMULATION · SYNTHETIC SUPPLIERS · ISOLATED FROM BASELINE"
              : "SYNTHETIC SUPPLIERS · NET OF SAFE TRANSFERS"}
          </span>
          <h2 id={headingId}>
            {isCrisis ? "Crisis-Adjusted Procurement Intelligence" : "Procurement Intelligence"}
          </h2>
          <p>
            {isCrisis
              ? `Simulated crisis procurement (${scenarioLabel ?? "active scenario"}), separate from the normal dashboard baseline. Synthetic catalog only.`
              : "Simulated catalog and cost units for demo planning, not real supplier quotes."}
          </p>
        </div>
        <span className="app-count-tag">
          {purchaseCount} purchases · {formatUnits(totalRecommendedUnits)} units · {formatCost(totalEstimatedCost)} sim. cost
        </span>
      </div>

      {decisions.length === 0 ? (
        <div className="app-empty">No purchase or transfer-backed procurement decisions are required by the current plan.</div>
      ) : (
        <>
          <div className="procurement-decision-list">
            {visibleDecisions.map((item) => {
            const eligibleCount = item.supplierOptions.filter((option) => option.eligible).length;
            const selectedId = item.selectedSupplier?.supplierId ?? null;
            const fallbackId = item.fallbackSupplier?.supplierId ?? null;

            return (
              <article className={`procurement-decision decision-status-${item.status}`} key={item.inventoryId}>
                <div className="procurement-decision-heading">
                  <div className="procurement-decision-title">
                    <strong>{item.medicineName}</strong>
                    <span>{item.facilityName} · {item.forecastDailyDemand.toFixed(2)} units/day</span>
                  </div>
                  <div className="procurement-badges">
                    <span className={`procurement-status status-${item.status}`}>{statusLabels[item.status]}</span>
                    <span className={`procurement-urgency urgency-${item.urgency}`}>{item.urgency}</span>
                  </div>
                </div>

                <div className="procurement-need-grid">
                  <div>
                    <span>Current usable stock</span>
                    <strong>{formatUnits(item.currentUsableStockUnits)} units</strong>
                  </div>
                  <div>
                    <span>Projected post-transfer</span>
                    <strong>{formatUnits(item.projectedPostTransferStockUnits)} units</strong>
                  </div>
                  <div>
                    <span>Safe transfer cover</span>
                    <strong>{formatUnits(item.safeTransferCoverageUnits)} units</strong>
                  </div>
                  <div>
                    <span>Confirmed inbound</span>
                    <strong>{formatUnits(item.confirmedIncomingUnits)} units</strong>
                  </div>
                  <div>
                    <span>Planner required</span>
                    <strong>{formatUnits(item.requiredPurchaseUnits)} units</strong>
                  </div>
                  <div>
                    <span>Recommended order</span>
                    <strong>{formatUnits(item.recommendedPurchaseUnits)} units</strong>
                  </div>
                  <div>
                    <span>Reorder point</span>
                    <strong>{formatUnits(item.reorderPointUnits)} units</strong>
                  </div>
                  <div>
                    <span>Predicted stockout</span>
                    <strong>{formatStockout(item.predictedDaysToStockout)}</strong>
                  </div>
                </div>

                {item.status === "purchase" && item.selectedSupplier ? (
                  <div className="procurement-selected-supplier">
                    <div className="procurement-selected-kicker">
                      <span>Selected synthetic supplier</span>
                      <b>Rank #{item.selectedSupplier.rank ?? 1} · Score {item.selectedSupplier.rankScore}</b>
                    </div>
                    <div className="procurement-order-line">
                      <div>
                        <span>Supplier</span>
                        <strong>{item.selectedSupplier.supplierName}</strong>
                      </div>
                      <div>
                        <span>Order qty</span>
                        <strong>{formatUnits(item.recommendedPurchaseUnits)} units</strong>
                      </div>
                      <div>
                        <span>Estimated total</span>
                        <strong>{formatCost(item.estimatedCost ?? 0)} sim. cost</strong>
                      </div>
                    </div>
                    <div className="procurement-supplier-facts">
                      <span>{formatCost(item.selectedSupplier.unitPrice)} / unit (sim.)</span>
                      <span>{item.selectedSupplier.leadTimeDays}d lead time</span>
                      <span>ETA {item.selectedSupplier.expectedDeliveryDate}</span>
                      <span>MOQ {formatUnits(item.selectedSupplier.minimumOrderQuantity)}</span>
                      <span>{item.selectedSupplier.reliabilityPercent}% sim. reliability</span>
                    </div>
                    <div
                      className={
                        item.selectedSupplier.arrivesBeforeStockout === false
                          ? "procurement-delivery-risk late"
                          : "procurement-delivery-risk on-time"
                      }
                    >
                      {item.selectedSupplier.arrivesBeforeStockout === false
                        ? `Delivery risk: ETA is after the ${item.predictedDaysToStockout?.toFixed(1) ?? "unknown"}-day stockout projection.`
                        : item.selectedSupplier.arrivesBeforeStockout === null
                          ? "No stockout date is projected for this position."
                          : "ETA arrives before the predicted stockout date."}
                    </div>
                    {item.fallbackSupplier && (
                      <FallbackQuoteBox quote={item.fallbackSupplier} hasActiveOrder />
                    )}
                  </div>
                ) : item.status === "transfer-preferred" ? (
                  <div className="procurement-transfer-choice status-box-transfer-preferred">
                    <strong>Safe transfer covers immediate replenishment; no purchase recommended.</strong>
                    <span>
                      {formatUnits(item.safeTransferCoverageUnits)} transfer units raise projected stock from{" "}
                      {formatUnits(item.currentUsableStockUnits)} to {formatUnits(item.projectedPostTransferStockUnits)} units.
                    </span>
                    {item.fallbackSupplier && (
                      <FallbackQuoteBox quote={item.fallbackSupplier} hasActiveOrder={false} />
                    )}
                  </div>
                ) : item.status === "confirmed-incoming" ? (
                  <div className="procurement-transfer-choice status-box-confirmed-incoming">
                    <strong>Confirmed inbound receipts cover this replenishment need.</strong>
                    <span>
                      {formatUnits(item.confirmedIncomingUnits)} confirmed incoming units are scheduled within the replenishment horizon.
                    </span>
                  </div>
                ) : item.status === "no-purchase-needed" ? (
                  <div className="procurement-transfer-choice status-box-no-purchase-needed">
                    <strong>No immediate purchase order is required.</strong>
                    <span>
                      Post-transfer stock ({formatUnits(item.projectedPostTransferStockUnits)} units) covers shorter-lead-time supplier reorder points.
                    </span>
                  </div>
                ) : (
                  <div className="procurement-transfer-choice procurement-risk">
                    <strong>No eligible supplier offer satisfies all constraints.</strong>
                    <span>
                      Orders are never inflated above calculated need to satisfy MOQ; review exclusions below.
                    </span>
                  </div>
                )}

                <p className="procurement-explanation">{item.explanation}</p>
                <p className="procurement-fallback">
                  <strong>Fallback:</strong> {item.fallback}
                </p>

                {item.supplierOptions.length > 0 && (
                  <details className="procurement-options">
                    <summary>
                      Compare {item.supplierOptions.length} synthetic supplier options ({eligibleCount} eligible)
                    </summary>
                    <div className="procurement-option-list">
                      {item.supplierOptions.map((option) => {
                        const isSelected = item.status === "purchase" && option.supplierId === selectedId;
                        const isFallback = option.supplierId === fallbackId && !isSelected;
                        return (
                          <div
                            className={`procurement-option ${option.eligible ? "is-eligible" : "is-excluded"}${isSelected ? " is-selected" : ""}`}
                            key={option.supplierId}
                          >
                            <div className="procurement-option-head">
                              <strong>
                                {option.rank === null ? "Excluded" : `#${option.rank}`} · {option.supplierName}
                              </strong>
                              {isSelected ? (
                                <span className="procurement-option-tag tag-selected">Selected</span>
                              ) : isFallback ? (
                                <span className="procurement-option-tag tag-fallback">Contingency</span>
                              ) : option.eligible ? (
                                <span className="procurement-option-tag tag-eligible">Score {option.rankScore}</span>
                              ) : (
                                <span className="procurement-option-tag tag-excluded">Ineligible</span>
                              )}
                            </div>
                            <div className="procurement-option-meta">
                              <span>{formatUnits(option.purchaseQuantity)} units</span>
                              <span>{formatCost(option.estimatedCost)} sim. cost</span>
                              <span>{formatCost(option.unitPrice)} / unit</span>
                              <span>{option.leadTimeDays}d lead</span>
                              <span>MOQ {formatUnits(option.minimumOrderQuantity)}</span>
                              <span>{option.reliabilityPercent}% rel.</span>
                            </div>
                            <p className="procurement-option-note">
                              {option.eligible
                                ? `ETA ${option.expectedDeliveryDate} · ${option.deliveryRisk} · ${option.expiryUnitsAtRisk} expiry risk units`
                                : `Excluded: ${option.exclusionReason ?? "Does not meet eligibility requirements."}`}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                )}
              </article>
            );
          })}
          </div>
          {isCrisis && orderedDecisions.length > CRISIS_PREVIEW_LIMIT && (
            <div className="procurement-expand-wrap">
              <button
                type="button"
                className="procurement-expand-button"
                onClick={() => setShowAllCrisis((current) => !current)}
              >
                {showAllCrisis
                  ? `Show top ${CRISIS_PREVIEW_LIMIT} prioritized decisions`
                  : `Show all ${orderedDecisions.length} crisis procurement decisions`}
              </button>
            </div>
          )}
        </>
      )}

      <div className="app-simulation-note">
        <span>i</span>
        <p>
          Simulated synthetic supplier catalog only (prices shown in simulated cost units). Quantities are never rounded up to MOQ; offers lacking availability, failing lead-time/shelf-life rules, or adding projected expiry exposure are excluded.
        </p>
      </div>
    </section>
  );
}
