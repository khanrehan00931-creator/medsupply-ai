# MedSupply AI Architecture

## Product Boundary

MedSupply AI is an explainable supply-chain decision-support platform for healthcare inventory planning. It is **not** a clinical triage, prescribing, or autonomous purchasing system. Every recommendation exposes its underlying inputs, rules, and fallback guidance; facility staff retain approval authority for all transfers and purchase orders.

All datasets, demand observations, transport networks, and supplier catalogs in this milestone are **deterministic synthetic fixtures**. Forecasting and decision intelligence are **transparent rule-based algorithms**, not trained machine-learning models or external generative AI APIs.

---

## Workspace Layout

```text
apps/
  api/                 Express 5 API, synthetic generators, domain engines, unit/API tests
  web/                 React 19 + Vite dashboard and client views
packages/
  contracts/           Shared TypeScript API/domain contracts and crisis metric helpers
docs/
  architecture.md      Architecture, domain engines, and roadmap
```

Pure domain logic lives in `apps/api/src/domain/` decoupled from Express transport handlers so every engine can be tested deterministically with plain TypeScript inputs.

---

## Technology Stack

- **Runtime**: Node.js 24.16.0 LTS (`.node-version`), npm 11 workspaces
- **Frontend**: React 19, TypeScript, Vite (`apps/web/src/api.ts`, `formatters.ts`, memoized dashboard and panel views)
- **API**: Express 5 (`HOST`/`PORT` binding, `CORS_ORIGIN` middleware, security headers, `16kb` JSON limit, strict query/body validation, immutable UTC-day baseline cache)
- **Testing**: `tsx --test` (`node:test` + `node:assert/strict`) for HTTP integration (`app.test.ts`) and domain engines (`supplyPlan.test.ts`, `procurementIntelligence.test.ts`)
- **Planned Persistence**: MySQL 8 with Prisma migrations and repository interfaces (not required or active in the current in-memory milestone)

---

## Data Flow & Domain Engines

### 1. Synthetic Network & Competition Mode (`apps/api/src/data/seed.ts`, `suppliers.ts`)
- **Standard Mode**: 5 facilities, 20 medicines (ambient and cold-chain), 100 inventory positions, 90 days of daily consumption (`9,000` records), directed transport routes, and 3 synthetic supplier offers per medicine (`60` catalog offers).
- **Competition Demo Mode**: Isolated 3-facility (`A`, `B`, `C`), 3-medicine (`X`, `Y`, `Z`), 9-position dataset (`810` consumption records) preserving exact starting quantities (`X: 5/100/20`, `Y: 80/10/15`, `Z: 20/15/120`) and a near-expiry batch at Facility B for Medicine X (`40` units at `+16` days).

### 2. Core Supply Planner (`apps/api/src/domain/supplyPlan.ts`)
- **Demand Forecast**: 28-day simple moving average and linearly recency-weighted moving average (selected for 14-day outlook, reorder points, and FEFO stockout estimation).
- **Reorder & Safety Targets**: `safetyStockUnits = ceil(demand * safetyStockDays)`, `reorderPointUnits = ceil(demand * (leadTimeDays + safetyStockDays))`, `shortageUnits = max(0, ceil(reorderPointUnits - usableNow))` (reorder-point gap, not unmet patient demand).
- **Batch Expiry Assessment**: Simulates daily FEFO consumption from the current UTC day (`availableFromDays` offset supported for in-transit lots) and classifies risk (`critical`, `high`, `medium`, `low`).
- **Redistribution**: Scores candidate transfers (`45%` shortage prevention, `25%` route feasibility, `30%` expiry priority), enforces storage compatibility, route availability, arrival before stockout, `> 7` shelf-life days on arrival, route capacity, pack-size multiples, and donor safety stock (`donorProjectedAfterTransferUnits >= donorSafetyStockUnits`). Evaluates standalone network expiry-risk reduction (`transferExpiryChecks`, `expiryTransferOpportunities`).
- **Baseline Procurement**: Computes residual `units = max(0, ceil(reorderPointUnits - usableStock - inbound + outbound))`.

### 3. Forecast Validation (`apps/api/src/domain/forecastValidation.ts`)
- Chronological rolling one-step backtesting over the final 20% of each series (72 training days, 18 held-out days), strictly excluding held-out future observations from each prediction. Reports overall and per-medicine `MAE` and `WAPE` alongside a last-observation baseline.

### 4. Procurement Intelligence 2.0 (`apps/api/src/domain/procurementIntelligence.ts`)
- Evaluates positions requiring replenishment review (`procurement`, `stockoutRisk`, `shortageUnits > 0`, or inbound safe transfers).
- Separates `currentUsableStockUnits` (before transfers/inbound) from `projectedPostTransferStockUnits` (after planned transfers only).
- Evaluates confirmed incoming transfers independently of supplier selection over `Math.max(record.leadTimeDays, maxOfferLeadTime)` for reporting and `Math.max(record.leadTimeDays, offer.leadTimeDays)` per offer; if a fast supplier can deliver before a projected stockout, later confirmed deliveries arriving after stockout do not suppress the urgent order.
- Runs two independent offer evaluations:
  - **Transfer-success (`netUnits`)**: Preserves planner `procurement.units` when present without double-subtracting inbound transfers, adjusted for supplier lead time (`supplierReorderPoint - reorderPointUnits`) minus confirmed incoming stock, checked against `positionWithTransfers`.
  - **Transfer-failure contingency (`fallbackUnits`)**: Removes inbound transfer quantities and batches (`positionWithoutInbound`) when `safeTransferCoverageUnits > 0` to compute an independent conditional `fallbackSupplier` quote. Contingency quantities are never added to `recommendedPurchaseUnits` or `estimatedCost`, and `transfer-preferred` fallback guidance takes precedence over generic late-supplier text.
- Enforces `Math.max(MOQ, packSize) <= purchaseQuantity` (never inflates quantities above calculated need), supplier stock availability, `> 7` shelf-life days after delivery, and full projected-position FEFO expiry safety (`expiryUnitsAtRisk` accounts for both the new batch and any displaced existing lots). Ranks eligible offers by on-time arrival before stockout, then `60%` delivery suitability, `25%` reliability, and `15%` price.

### 5. Decision Intelligence & Crisis Simulator (`decisionIntelligence.ts`, `crisisSimulator.ts`)
- **Decision Intelligence**: Generates structured `DecisionBrief` cards (`stockout`, `expiry`, `redistribution`, `procurement`) with problem, evidence, recommended action, reasoning, expected impact, and fallback guidance. Accepts optional `procurementIntelligence` and `crisisSummary` context for crisis-aware briefs.
- **Crisis Simulator**: Applies `demandIncreasePercent`, `supplierDelayDays` (once to facility `leadTimeDays` and once to `crisisCatalog` `offer.leadTimeDays`), `inventoryReductionPercent`, `transportDisruption` (`normal` / `delayed +3d` / `blocked`), and `closedFacilityId` (zeroes stock, disables routes, excludes confirmed incoming transfers to the closed facility, and redistributes historical demand proportionally) to an isolated clone. Re-runs `createSupplyPlan`, `createProcurementIntelligence`, and `createDecisionBriefs`, preserving exact parity under zero-disruption inputs.

---

## API, Environment & Security Boundaries

- `GET /api/health`: Process health check (`mode: "simulated"`).
- `GET /api/v1/supply/plan`: Strictly validates `mode` (`"standard"` default or `"competition"`; `400` otherwise), serves a UTC-date-keyed `deepFreeze` baseline cache with live `generatedAt` timestamps, and returns `SupplyPlanResponse`.
- `POST /api/v1/supply/crisis/simulate`: Validates `mode` (`400` if invalid) and strictly checks known `CrisisScenario` fields/values (`400` on unexpected keys, unsupported control values, or malformed JSON; `413` above `16kb`), reusing the immutable cached baseline plan when available.
- **Security headers & CORS**: Disables `x-powered-by`, enables `app.set("trust proxy", 1)`, applies `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`, and honors comma-separated `CORS_ORIGIN` (frontend requests configure `VITE_API_BASE_URL`). Error middleware returns safe JSON without stack traces.
- **Privacy & repository limits**: No real patient data, credentials, or `.env` files are stored. Source, docs, and lockfile remain well below the 10 MB repository limit; `node_modules`, `dist`, `.vite`, `.env*` (except `.env.example`), logs, and database/dataset artifacts are excluded via `.gitignore`.
