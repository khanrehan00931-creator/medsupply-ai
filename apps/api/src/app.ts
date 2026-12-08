import express from "express";
import type { CrisisScenario } from "@medsupply/contracts";
import { generateCompetitionData, generateSyntheticData } from "./data/seed.js";
import { generateSyntheticSupplierCatalog } from "./data/suppliers.js";
import { runCrisisSimulation } from "./domain/crisisSimulator.js";
import { createDecisionBriefs } from "./domain/decisionIntelligence.js";
import { validateForecasts } from "./domain/forecastValidation.js";
import { createProcurementIntelligence } from "./domain/procurementIntelligence.js";
import { createSupplyPlan } from "./domain/supplyPlan.js";

export const app = express();

function parseAllowedOrigins(rawOrigins: string | undefined): Set<string> {
  return new Set(
    (rawOrigins ?? "")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean)
  );
}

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

app.use(express.json());

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok", mode: "simulated" });
});

app.get("/api/v1/supply/plan", (request, response) => {
  const now = new Date();
  const datasetMode = request.query.mode === "competition" ? "competition" : "standard";
  const data = datasetMode === "competition" ? generateCompetitionData(now) : generateSyntheticData(now);
  const plan = createSupplyPlan(data, now);
  const supplierCatalog = generateSyntheticSupplierCatalog(data.medicines);
  response.json({
    ...plan,
    datasetMode,
    decisionBriefs: createDecisionBriefs(plan),
    forecastValidation: validateForecasts(data.consumption, data.medicines),
    supplierCatalog,
    procurementIntelligence: createProcurementIntelligence(data, plan, supplierCatalog, now)
  });
});

app.post("/api/v1/supply/crisis/simulate", (request, response) => {
  const body: unknown = request.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    response.status(400).json({ error: "A crisis scenario object is required." });
    return;
  }

  const input = body as Record<string, unknown>;
  const percentages = [0, 20, 40, 60];
  const supplierDelays = [0, 1, 3, 5, 7];
  const disruptions = ["normal", "delayed", "blocked"];
  const now = new Date();
  const datasetMode = request.query.mode === "competition" ? "competition" : "standard";
  const data = datasetMode === "competition" ? generateCompetitionData(now) : generateSyntheticData(now);
  const closedFacilityId = input.closedFacilityId;
  const validClosedFacility = closedFacilityId === null
    || (typeof closedFacilityId === "string" && data.facilities.some((facility) => facility.id === closedFacilityId));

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
  response.json(runCrisisSimulation(data, scenario, now));
});

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  if (error instanceof SyntaxError && "status" in error && (error as { status?: number }).status === 400) {
    response.status(400).json({ error: "Invalid JSON request body." });
    return;
  }
  response.status(500).json({ error: "Internal server error." });
});