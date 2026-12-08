# MedSupply AI

MedSupply AI is an open-source medicine supply-chain intelligence workspace designed to help healthcare facilities anticipate stockouts, manage batch expiry risk, redistribute surplus inventory safely, and evaluate procurement options with transparent, deterministic explanations.

> [!IMPORTANT]
> **Simulation & Research Disclosures**
> - All facility records, consumption histories, inventory lots, transport routes, and supplier catalogs are **synthetic**.
> - Forecasting, expiry, redistribution, procurement ranking, and decision briefs are **deterministic rule-based calculations**, not a trained machine-learning model or external LLM.
> - Supplier unit prices, lead times, minimum order quantities (MOQs), availability, and reliability figures are **simulated cost units and demo parameters**, not real supplier quotations.
> - Forecast backtesting metrics reflect **synthetic historical data only** and are not guarantees of real-world accuracy.
> - **No live hospital, pharmacy, supplier, or government system integration exists.** Simulation outputs do not establish clinical suitability or guarantee real-world cost or waste reductions; facility staff retain full operational approval authority.

---

## Problem & Solution Overview

Healthcare clinics and regional supply networks often experience simultaneous shortages at one facility and expiring stock at another because replenishment decisions rely on static counts rather than forward demand, transit times, and lot-level expiry dates.

MedSupply AI addresses this through five integrated, inspectable engines:
1. **Predictive Stockout Detection**: 28-day moving-average and recency-weighted moving-average demand forecasts project FEFO lot depletion and stockout dates against supplier lead times.
2. **Expiry Intelligence 2.0**: Batch-level FEFO consumption modeling estimates units at risk before expiry, classifies risk (`Low`, `Medium`, `High`, `Critical`), and checks whether inter-facility transfers reduce total network expiry exposure.
3. **Smart Inventory Redistribution**: Matches donor surplus above safety stock to recipient shortfalls across compatible (`ambient` / `cold-chain`), available routes arriving before stockout with more than 7 shelf-life days remaining on arrival.
4. **Procurement Intelligence 2.0**: Evaluates synthetic supplier offers using supplier-specific lead-time reorder points, independent confirmed-inbound horizons, MOQ non-inflation rules, full projected-position expiry safety, and independent transfer-failure contingency quotes.
5. **Explainable Decision Briefs & Crisis Simulator**: Surfaces evidence-backed action briefs and lets users stress-test demand spikes, supplier delays, inventory losses, transport disruptions, and facility closures without altering baseline data.

---

## Tech Stack & Workspace Map

- **Runtime**: Node.js 24+ and npm 11+ (npm workspaces)
- **Frontend**: React 19, TypeScript, Vite (`apps/web`)
- **Backend**: Express 5, TypeScript (`apps/api`)
- **Shared Contracts**: TypeScript domain and API types (`packages/contracts`)
- **Persistence Plan**: In-memory deterministic simulation today; MySQL 8 and Prisma are planned for future persistence (not required to run).

```text
apps/
  api/                 Express 5 API, synthetic seed/supplier generators, domain engines, tests
  web/                 React 19 dashboard, SVG forecast chart, procurement & crisis panels
packages/
  contracts/           Shared TypeScript types and crisis metric helpers
docs/
  architecture.md      Domain boundaries, methodology, and evolution plan
```

---

## Quick Start (Install, Run, Test, Build)

### Prerequisites
- Node.js `24` or newer
- npm `11` or newer

### Environment Variables
See `.env.example`:
- `PORT`: API server port (default `4000`, bound to `127.0.0.1`).
- `DATABASE_URL`: Placeholder for planned MySQL 8 / Prisma integration (unused in the current in-memory simulation mode).

### Commands
```powershell
npm install
npm run dev
```

- Frontend Vite dev server normally opens at `http://127.0.0.1:5173` (or the next free port if `5173` is busy) and proxies `/api` requests to `http://127.0.0.1:4000`.
- Run API domain tests: `npm test` (executes `tsx --test src/domain/supplyPlan.test.ts src/domain/procurementIntelligence.test.ts`).
- Run production builds and TypeScript checks: `npm run build` (compiles `@medsupply/api` via `tsc` and validates/bundles `@medsupply/web` via `tsc --noEmit` + `vite build`).
- Run full test + build check: `npm run check`.

---

## Methodologies

### 1. Demand Forecasting & Rolling Backtest Validation
- **Forecasting**: Uses the trailing 28 days of synthetic daily consumption per facility-medicine pair to compute both a simple moving average and a linearly recency-weighted moving average (used for 14-day demand outlooks, reorder points, and FEFO stockout projections).
- **Backtesting (`Forecast Validation`)**: Evaluates moving average, recency-weighted moving average, and a last-observation baseline using chronological rolling one-step validation over the held-out final 20% (days 73–90 of 90) of each synthetic series. Each prediction uses strictly earlier dates (`MAE` in units/day; `WAPE` as `%` of held-out actual volume, or `N/A` when held-out volume is `0`).
- **Observed synthetic backtest results**:
  - Standard Mode (`1,800` held-out observations): Moving Average `MAE 0.80 / WAPE 14.45%`, Weighted Average `MAE 0.82 / WAPE 14.94%`, Last Observation `MAE 1.26 / WAPE 22.87%`.
  - Competition Mode (`162` held-out observations): Moving Average `MAE 0.54 / WAPE 16.22%`, Weighted Average `MAE 0.57 / WAPE 16.85%`, Last Observation `MAE 0.89 / WAPE 26.47%`.

### 2. Expiry Intelligence & Smart Redistribution
- Simulates daily FEFO batch depletion from the current UTC day through each batch's expiry date. Risk thresholds: **Critical** (`<= 7` days remaining or expired), **High** (`<= 30` days or `>= 50%` at risk), **Medium** (`<= 60` days or `>= 20%` at risk), and **Low** otherwise.
- Transfer proposals require an available, storage-compatible route arriving before the recipient's predicted stockout, `> 7` shelf-life days remaining on arrival, route capacity compliance, pack-size multiples, and donor stock staying at or above donor safety stock (`donorProjectedAfterTransferUnits >= donorSafetyStockUnits`). Proposals are scored using `45%` shortage prevention, `25%` route feasibility, and `30%` expiry priority.

### 3. Procurement Intelligence 2.0
- Evaluates three synthetic suppliers per medicine (`Northstar Medical Supply`, `CivicCare Distribution`, `Community Health Wholesale`) using simulated price factors, base lead times, pack-adjusted MOQs, stock availability, reliability percentages, and post-delivery shelf life.
- Computes supplier-specific reorder points (`Math.ceil(demand * (offer.leadTimeDays + safetyStockDays))`) and subtracts confirmed incoming stock arriving within an explicit replenishment horizon (`Math.max(record.leadTimeDays, maxOfferLeadTime)` for item reporting; `Math.max(record.leadTimeDays, offer.leadTimeDays)` per offer), independently of supplier selection.
- Evaluates **transfer-success** (`netUnits` on the projected post-transfer position) and **transfer-failure contingency** (`fallbackUnits` with proposed inbound transfers removed) independently. Contingency quantities (`fallbackSupplier`) are clearly labeled conditional and are **never** added to `recommendedPurchaseUnits` or `estimatedCost`.
- Rejects offers that fail MOQ (never inflates quantities to meet MOQ), lack available units, offer `<= 7` days post-delivery shelf life, or increase expiry risk anywhere across the projected inventory position. Eligible offers are prioritized by on-time arrival before stockout, then ranked (`60%` delivery suitability, `25%` reliability, `15%` price).

### 4. Crisis Simulation & Crisis-Aware Decision Briefs
- Clones the selected dataset (`standard` or `competition`) in memory and applies demand growth (`0–60%`), supplier delivery delays (`0–7` days, applied once to facility lead times and crisis supplier offers), inventory reductions (`0–60%`), transport disruptions (`normal`, `delayed +3 days`, `blocked`), or facility closure (zeroes closed stock, disables its routes, excludes confirmed incoming transfers to the closed facility, and redistributes its historical demand proportionally to open facilities).
- Recalculates the full supply plan, crisis-adjusted `procurementIntelligence`, and `decisionBriefs`, while preserving exact baseline parity under zero-disruption settings. Note: `Projected shortage units` / `Reorder-point gap units` measures usable stock below the lead-time-plus-safety-stock target, **not** actual unmet patient demand.

---

## Competition Demo Mode

Switch to **Competition Demo Mode** at the top of the dashboard to load an isolated, deterministic 3-facility (`Facility A`, `Facility B`, `Facility C`), 3-medicine (`Medicine X`, `Medicine Y`, `Medicine Z`), 9-position dataset with 90 days of synthetic demand:

| Facility | Medicine X | Medicine Y | Medicine Z |
|---|---:|---:|---:|
| Facility A | 5 | 80 | 20 |
| Facility B | 100 | 10 | 15 |
| Facility C | 20 | 15 | 120 |

- **Demonstrated challenge scenario**: Facility A faces an urgent stockout of Medicine X (~4 days), while Facility B holds 100 units including a 40-unit near-expiry lot (+16 days). The planner proposes a safe 17-unit transfer over a 2-day route from B to A, preserving Facility B's safety stock, reducing network expiry exposure, classifying Facility A Medicine X as `Transfer preferred` with a conditional fallback quote, and avoiding duplicate procurement.
- Click **Reset Competition Scenario** to restore the initial competition state and reset simulator controls.

---

## API Endpoints

- `GET /api/health` — Returns `{ "status": "ok", "mode": "simulated" }`.
- `GET /api/v1/supply/plan?mode=standard|competition` — Generates the synthetic dataset (defaults to `standard`) and returns `SupplyPlanResponse` (`assessments`, `batchExpiryAssessments`, `transfers`, `transferExpiryChecks`, `expiryTransferOpportunities`, `procurement`, `datasetMode`, `decisionBriefs`, `forecastValidation`, `supplierCatalog`, `procurementIntelligence`).
- `POST /api/v1/supply/crisis/simulate?mode=standard|competition` — Validates a `CrisisScenario` JSON body (`demandIncreasePercent`, `supplierDelayDays`, `inventoryReductionPercent`, `transportDisruption`, `closedFacilityId`) and returns `CrisisSimulationResult` (`generatedAt`, `scenario`, `summary`, `baseline`, `simulated`, `simulatedPlan`, `topRisks`, `procurementIntelligence`, `decisionBriefs`). Returns HTTP `400` JSON on malformed JSON or unsupported control values.

---

## Known Limitations & Future Work

- **In-memory simulation only**: MySQL 8 / Prisma persistence, authentication, role-based permissions, and purchase-order/transfer approval audit workflows are planned for future milestones.
- **Synthetic parameters**: Supplier pricing (`sim. cost` units), availability, shelf life, and demand series are deterministic synthetic fixtures; real deployments require validated historical EHR/LMIS feeds, real vendor EDI/catalog integrations, and clinical governance.
- **CSS troubleshooting**: If styles fail to load after editing CSS during local development, stop any older Vite process for this workspace and restart `npm run dev`.
