import express from "express";
import type { CrisisScenario } from "@medsupply/contracts";
import { generateCompetitionData, generateSyntheticData } from "./data/seed.js";
import { generateSyntheticSupplierCatalog } from "./data/suppliers.js";
import { runCrisisSimulation } from "./domain/crisisSimulator.js";
import { createDecisionBriefs } from "./domain/decisionIntelligence.js";
import { validateForecasts } from "./domain/forecastValidation.js";
import { createProcurementIntelligence } from "./domain/procurementIntelligence.js";
import { createSupplyPlan } from "./domain/supplyPlan.js";

type DatasetMode = "standard" | "competition";

interface CachedBaselineBundle {
  utcDate: string;
  data: ReturnType<typeof generateSyntheticData>;
  plan: ReturnType<typeof createSupplyPlan>;
  supplierCatalog: ReturnType<typeof generateSyntheticSupplierCatalog>;
  responseBody: Record<string, unknown>;
}

const baselineCache = new Map<string, CachedBaselineBundle>();

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function getBaselineBundle(datasetMode: DatasetMode, now: Date): CachedBaselineBundle {
  const utcDate = now.toISOString().slice(0, 10);
  const cacheKey = `${datasetMode}:${utcDate}`;
  const cached = baselineCache.get(cacheKey);
  if (cached) return cached;

  // Drop stale entries from previous UTC days so the cache stays bounded to 2 active modes.
  for (const [key, entry] of baselineCache) {
    if (entry.utcDate !== utcDate) baselineCache.delete(key);
  }

  const data = datasetMode === "competition" ? generateCompetitionData(now) : generateSyntheticData(now);
  const plan = createSupplyPlan(data, now);
  const supplierCatalog = generateSyntheticSupplierCatalog(data.medicines);
  const procurementIntelligence = createProcurementIntelligence(data, plan, supplierCatalog, now);
  const responseBody = deepFreeze({
    ...plan,
    datasetMode,
    decisionBriefs: createDecisionBriefs(plan),
    forecastValidation: validateForecasts(data.consumption, data.medicines),
    supplierCatalog,
    procurementIntelligence
  });
  const bundle: CachedBaselineBundle = deepFreeze({
    utcDate,
    data,
    plan,
    supplierCatalog,
    responseBody
  });
  baselineCache.set(cacheKey, bundle);
  return bundle;
}

export const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

const ALLOWED_CRISIS_KEYS = new Set([
  "demandIncreasePercent",
  "supplierDelayDays",
  "inventoryReductionPercent",
  "transportDisruption",
  "closedFacilityId"
]);

function parseAllowedOrigins(rawOrigins: string | undefined): Set<string> {
  return new Set(
    (rawOrigins ?? "")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean)
  );
}

function parseDatasetMode(rawMode: unknown): DatasetMode | null {
  if (rawMode === undefined) return "standard";
  if (rawMode === "standard" || rawMode === "competition") return rawMode;
  return null;
}

app.use((_request, response, next) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Cache-Control", "no-store");
  next();
});

app.use((request, response, next) => {
  const originHeader = request.headers.origin;
  if (!originHeader) {
    if (request.method === "OPTIONS") {
      response.status(204).end();
      return;
    }
    next();
    return;
  }

  const requestOrigin = originHeader.trim().replace(/\/+$/, "");
  const allowedOrigins = parseAllowedOrigins(process.env.CORS_ORIGIN);
  const isAllowed = allowedOrigins.has(requestOrigin);

  if (isAllowed) {
    response.setHeader("Access-Control-Allow-Origin", requestOrigin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }

  if (request.method === "OPTIONS") {
    response.status(isAllowed ? 204 : 403).end();
    return;
  }

  next();
});

app.use(express.json({ limit: "16kb" }));

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok", mode: "simulated" });
});

app.get("/api/v1/supply/plan", (request, response) => {
  const datasetMode = parseDatasetMode(request.query.mode);
  if (datasetMode === null) {
    response.status(400).json({ error: "Unsupported dataset mode. Use 'standard' or 'competition'." });
    return;
  }
  const now = new Date();
  const baseline = getBaselineBundle(datasetMode, now);
  response.json({
    ...baseline.responseBody,
    generatedAt: now.toISOString()
  });
});

app.post("/api/v1/supply/crisis/simulate", (request, response) => {
  const datasetMode = parseDatasetMode(request.query.mode);
  if (datasetMode === null) {
    response.status(400).json({ error: "Unsupported dataset mode. Use 'standard' or 'competition'." });
    return;
  }

  const body: unknown = request.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    response.status(400).json({ error: "A crisis scenario object is required." });
    return;
  }

  const input = body as Record<string, unknown>;
  const unexpectedKeys = Object.keys(input).filter((key) => !ALLOWED_CRISIS_KEYS.has(key));
  if (unexpectedKeys.length > 0) {
    response.status(400).json({ error: "The crisis scenario contains unsupported fields." });
    return;
  }
  const percentages = [0, 20, 40, 60];
  const supplierDelays = [0, 1, 3, 5, 7];
  const disruptions = ["normal", "delayed", "blocked"];
  const now = new Date();
  const baseline = getBaselineBundle(datasetMode, now);
  const closedFacilityId = input.closedFacilityId;
  const validClosedFacility = closedFacilityId === null
    || (typeof closedFacilityId === "string" && baseline.data.facilities.some((facility) => facility.id === closedFacilityId));

  if (!percentages.includes(input.demandIncreasePercent as number)
    || !supplierDelays.includes(input.supplierDelayDays as number)
    || !percentages.includes(input.inventoryReductionPercent as number)
    || !disruptions.includes(input.transportDisruption as string)
    || !validClosedFacility) {
    response.status(400).json({ error: "The crisis scenario contains an unsupported control value." });
    return;
  }

  const scenario: CrisisScenario = {
    demandIncreasePercent: input.demandIncreasePercent as CrisisScenario["demandIncreasePercent"],
    supplierDelayDays: input.supplierDelayDays as CrisisScenario["supplierDelayDays"],
    inventoryReductionPercent: input.inventoryReductionPercent as CrisisScenario["inventoryReductionPercent"],
    transportDisruption: input.transportDisruption as CrisisScenario["transportDisruption"],
    closedFacilityId: closedFacilityId as string | null
  };
  response.json(runCrisisSimulation(baseline.data, scenario, now, baseline.supplierCatalog, baseline.plan));
});

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  const errObj = typeof error === "object" && error !== null
    ? error as { status?: number; statusCode?: number; type?: string }
    : {};
  if (errObj.type === "entity.too.large" || errObj.status === 413 || errObj.statusCode === 413) {
    response.status(413).json({ error: "Request body exceeds the 16kb size limit." });
    return;
  }
  if (error instanceof SyntaxError && (errObj.status === 400 || errObj.statusCode === 400 || errObj.type === "entity.parse.failed")) {
    response.status(400).json({ error: "Invalid JSON request body." });
    return;
  }
  response.status(500).json({ error: "Internal server error." });
});