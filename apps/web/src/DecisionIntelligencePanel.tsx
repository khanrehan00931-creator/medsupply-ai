import { memo } from "react";
import type { DecisionBrief, DecisionKind } from "@medsupply/contracts";

const kindLabels: Record<DecisionKind, string> = {
  stockout: "Stockout prevention",
  expiry: "Expiry management",
  redistribution: "Network redistribution",
  procurement: "Procurement"
};

export const DecisionIntelligencePanel = memo(function DecisionIntelligencePanel({
  decisions,
  variant = "baseline",
  scenarioLabel
}: {
  decisions: DecisionBrief[];
  variant?: "baseline" | "crisis";
  scenarioLabel?: string;
}) {
  const isCrisis = variant === "crisis";
  const sectionId = isCrisis ? "crisis-decision-intelligence" : "decision-intelligence";
  const headingId = isCrisis ? "crisis-decision-heading" : "decision-heading";

  return (
    <section
      className={`app-panel decision-panel${isCrisis ? " crisis-decision-panel" : ""}`}
      id={sectionId}
      aria-labelledby={headingId}
    >
      <div className="app-panel-heading decision-panel-heading">
        <div>
          <span className="app-kicker">
            {isCrisis
              ? "CRISIS SIMULATION · DETERMINISTIC · ISOLATED FROM BASELINE"
              : "DETERMINISTIC · PLANNER-DERIVED · NO EXTERNAL AI"}
          </span>
          <h2 id={headingId}>{isCrisis ? "Crisis Decision Briefs" : "Explainable decision intelligence"}</h2>
          <p>
            {isCrisis
              ? `Action briefs derived from the simulated crisis plan (${scenarioLabel ?? "active scenario"}), separate from normal dashboard recommendations.`
              : "Facts and recommendations derived from this supply plan. Estimates are not guarantees."}
          </p>
        </div>
        <span className="app-count-tag">{decisions.length} decisions</span>
      </div>
      {decisions.length === 0 ? <div className="app-empty">No action-level decisions were generated from the current plan.</div> : (
        <div className="decision-grid">
          {decisions.map((decision) => (
            <article className="decision-card" key={decision.id}>
              <div className="decision-card-heading"><span className={`decision-kind kind-${decision.kind}`}>{kindLabels[decision.kind]}</span><span className={`decision-priority priority-${decision.priority}`}>{decision.priority}</span></div>
              <h3>{decision.title}</h3>
              <p className="decision-subject">{decision.medicineName} · {decision.facilityName}</p>
              <section className="decision-section"><h4>Problem</h4><p>{decision.problem}</p></section>
              <section className="decision-section"><h4>Evidence</h4><dl className="decision-evidence">{decision.evidence.map((item) => <div key={`${decision.id}-${item.label}`}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl></section>
              <section className="decision-section"><h4>Recommended action</h4><p className="decision-action">{decision.recommendedAction}</p></section>
              <details className="decision-reasoning"><summary>Why this action</summary><p>{decision.whyThisAction}</p><h4>Expected impact</h4><p>{decision.expectedImpact}</p><h4>Fallback</h4><p>{decision.fallback}</p></details>
            </article>
          ))}
        </div>
      )}
      <div className="decision-disclaimer">Planner facts are calculated from current synthetic inventory, 28-day weighted demand, lot expiry, route constraints, and proposed transfers. Review recommendations before acting.</div>
    </section>
  );
});
