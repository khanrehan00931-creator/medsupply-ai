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
- Node.js `24.16.0` (pinned in `.node-version`) or newer
- npm `11` or newer

### Environment Variables
See `.env.example`:
- `HOST`: API listening interface (`apps/api/src/server.ts`, defaults to `0.0.0.0`).
- `PORT`: API listening port (`apps/api/src/server.ts`, validated `1..65535`, defaults to `4000`).
- `CORS_ORIGIN`: Optional comma-separated list of allowed browser origins for CORS (`apps/api/src/app.ts`). Requests without an `Origin` header (local Vite proxy, server-to-server checks) are allowed; disallowed `OPTIONS` preflight requests return HTTP `403`, and disallowed cross-origin requests do not receive `Access-Control-Allow-Origin`.
- `VITE_API_BASE_URL`: Optional Vite build-time API origin (`apps/web/src/api.ts`, trailing slashes trimmed). Leave unset in local dev to use the Vite `/api` proxy; set to the deployed API URL when hosting the frontend separately.
- `DATABASE_URL`: Placeholder for planned MySQL 8 / Prisma integration (unused in the current in-memory simulation mode).

### Commands
```powershell
npm install
npm run dev
```

- Frontend Vite dev server normally opens at `http://127.0.0.1:5173` (or the next free port if `5173` is busy) and proxies `/api` requests to `http://127.0.0.1:4000`.
- Run API & HTTP test suite (`62` tests): `npm test` (executes `tsx --test src/app.test.ts src/domain/supplyPlan.test.ts src/domain/procurementIntelligence.test.ts`). Note: restricted sandboxes that block loopback TCP (`127.0.0.1`) will fail the `6` Express HTTP integration tests with `EACCES` while all `56` domain tests pass; in a standard environment all `62/62` tests pass.
- Run TypeScript checks across API & Web: `npx tsc -p apps/api/tsconfig.json --noEmit` and `npx tsc -p apps/web/tsconfig.json --noEmit`.
- Run production builds: `npm run build` (compiles `@medsupply/api` via `tsc` into `apps/api/dist/` and validates/bundles `@medsupply/web` via `tsc --noEmit` + `vite build` into `apps/web/dist/`).
- Run full test + build verification: `npm run check`.

### Free-Tier Deployment (Render + Netlify)
- **Backend API (Render Web Service)**:
  - Build command: `npm install && npm run build`
  - Start command: `npm run start --workspace @medsupply/api` (runs `node dist/server.js`)
  - Environment variables: `CORS_ORIGIN=https://<your-netlify-site>.netlify.app` (`HOST=0.0.0.0` and `PORT` are handled automatically).
- **Frontend UI (Netlify Static Site)**:
  - Build command: `npm run build --workspace @medsupply/web`
  - Publish directory: `apps/web/dist`
  - Environment variable: `VITE_API_BASE_URL=https://<your-render-service>.onrender.com`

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
- Computes supplier-specific reorder points (`Math.ceil(demand * (offer.leadTimeDays + safetyStockDays))`) and subtracts confirmed incoming stock arriving within the offer horizon (`Math.max(record.leadTimeDays, offer.leadTimeDays)`), independently of supplier selection. When a fast supplier can deliver before a projected immediate stockout, confirmed deliveries arriving *after* the projected stockout do not suppress the urgent pre-stockout purchase requirement.
- Evaluates **transfer-success** (`netUnits` on the projected post-transfer position) and **transfer-failure contingency** (`fallbackUnits` with proposed inbound transfers removed) independently. Contingency quantities (`fallbackSupplier`) are clearly labeled conditional and are **never** added to `recommendedPurchaseUnits` or `estimatedCost`, and `transfer-preferred` fallback guidance preserves transfer-preferred actions even if the contingency supplier would arrive late.
- Enforces `Math.max(MOQ, packSize)` as the minimum order floor without rounding up or inflating orders beyond the calculated requirement, and rejects offers lacking available units, offering `<= 7` days post-delivery shelf life, or increasing expiry risk anywhere across the projected inventory position. Eligible offers are prioritized by on-time arrival before stockout, then ranked (`60%` delivery suitability, `25%` reliability, `15%` price).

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

## API Endpoints & Security Controls

- `GET /api/health` — Returns `{ "status": "ok", "mode": "simulated" }`.
- `GET /api/v1/supply/plan?mode=standard|competition` — Validates `mode` (`"standard"` default, `"competition"`, or HTTP `400` on invalid/array values), uses a UTC-date-keyed immutable (`deepFreeze`) baseline cache with fresh `generatedAt` timestamps, and returns `SupplyPlanResponse` (`assessments`, `batchExpiryAssessments`, `transfers`, `transferExpiryChecks`, `expiryTransferOpportunities`, `procurement`, `datasetMode`, `decisionBriefs`, `forecastValidation`, `supplierCatalog`, `procurementIntelligence`).
- `POST /api/v1/supply/crisis/simulate?mode=standard|competition` — Validates `mode` (`400` if invalid) and strictly checks a `CrisisScenario` JSON object (`demandIncreasePercent`, `supplierDelayDays`, `inventoryReductionPercent`, `transportDisruption`, `closedFacilityId`), returning HTTP `400` JSON on unsupported keys/values or malformed JSON and HTTP `413` JSON above `16kb`. Returns `CrisisSimulationResult` reusing the cached baseline plan without mutating it.
- **Security Headers & Proxy**: Disables `x-powered-by`, sets `app.set("trust proxy", 1)`, applies `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`, and omits stack traces on all `400`/`413`/`500` JSON errors.

---

## Known Limitations & Future Work

- **In-memory simulation only**: MySQL 8 / Prisma persistence, authentication, role-based permissions, and purchase-order/transfer approval audit workflows are planned for future milestones.
- **Synthetic parameters**: Supplier pricing (`sim. cost` units), availability, shelf life, and demand series are deterministic synthetic fixtures; real deployments require validated historical EHR/LMIS feeds, real vendor EDI/catalog integrations, and clinical governance.
- **CSS troubleshooting**: If styles fail to load after editing CSS during local development, stop any older Vite process for this workspace and restart `npm run dev`.
