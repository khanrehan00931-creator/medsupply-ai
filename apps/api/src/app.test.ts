import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { app } from "./app.js";

function validCrisisScenario() {
  return {
    demandIncreasePercent: 0,
    supplierDelayDays: 0,
    inventoryReductionPercent: 0,
    transportDisruption: "normal",
    closedFacilityId: null
  };
}

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test("API sets security headers, trust proxy, and removes x-powered-by", async () => {
  assert.equal(app.get("trust proxy"), 1);

  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`);
    const payload = await response.json() as { status: string; mode: string };

    assert.equal(response.status, 200);
    assert.deepEqual(payload, { status: "ok", mode: "simulated" });
    assert.equal(response.headers.get("x-powered-by"), null);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("cache-control"), "no-store");
  });
});

test("API rejects invalid mode query parameters with 400", async () => {
  await withServer(async (baseUrl) => {
    const cases = [
      `${baseUrl}/api/v1/supply/plan?mode=invalid`,
      `${baseUrl}/api/v1/supply/plan?mode=`,
      `${baseUrl}/api/v1/supply/plan?mode=standard&mode=competition`
    ];

    for (const url of cases) {
      const response = await fetch(url);
      const body = await response.json() as { error?: string };
      assert.equal(response.status, 400);
      assert.match(body.error ?? "", /Unsupported dataset mode/i);
    }

    const crisisInvalidMode = await fetch(`${baseUrl}/api/v1/supply/crisis/simulate?mode=bad`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validCrisisScenario())
    });
    const crisisBody = await crisisInvalidMode.json() as { error?: string };
    assert.equal(crisisInvalidMode.status, 400);
    assert.match(crisisBody.error ?? "", /Unsupported dataset mode/i);
  });
});

test("API rejects malformed JSON, unexpected fields, and >16kb payloads safely", async () => {
  await withServer(async (baseUrl) => {
    const malformed = await fetch(`${baseUrl}/api/v1/supply/crisis/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{\"demandIncreasePercent\": 20,"
    });
    const malformedJson = await malformed.json() as { error?: string; stack?: unknown };
    assert.equal(malformed.status, 400);
    assert.equal(malformedJson.error, "Invalid JSON request body.");
    assert.equal(malformedJson.stack, undefined);

    const extraField = await fetch(`${baseUrl}/api/v1/supply/crisis/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...validCrisisScenario(), unexpectedKey: "inject" })
    });
    const extraFieldJson = await extraField.json() as { error?: string };
    assert.equal(extraField.status, 400);
    assert.match(extraFieldJson.error ?? "", /unsupported fields/i);

    const oversized = await fetch(`${baseUrl}/api/v1/supply/crisis/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...validCrisisScenario(), closedFacilityId: "x".repeat(20_000) })
    });
    const oversizedJson = await oversized.json() as { error?: string; stack?: unknown };
    assert.equal(oversized.status, 413);
    assert.equal(oversizedJson.error, "Request body exceeds the 16kb size limit.");
    assert.equal(oversizedJson.stack, undefined);
  });
});

test("API handles CORS preflight, GET, and POST for allowed, unlisted, and omitted origins", async () => {
  const previousCorsOrigin = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = "https://medsupply-demo.netlify.app/";

  try {
    await withServer(async (baseUrl) => {
      const allowedOrigin = "https://medsupply-demo.netlify.app";
      const unlistedOrigin = "https://unlisted-origin.example";

      const allowedPreflight = await fetch(`${baseUrl}/api/v1/supply/crisis/simulate`, {
        method: "OPTIONS",
        headers: { Origin: allowedOrigin }
      });
      assert.equal(allowedPreflight.status, 204);
      assert.equal(allowedPreflight.headers.get("access-control-allow-origin"), allowedOrigin);
      assert.equal(allowedPreflight.headers.get("vary"), "Origin");
      assert.equal(allowedPreflight.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
      assert.equal(allowedPreflight.headers.get("access-control-allow-headers"), "Content-Type");

      const allowedGet = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: allowedOrigin }
      });
      assert.equal(allowedGet.status, 200);
      assert.equal(allowedGet.headers.get("access-control-allow-origin"), allowedOrigin);

      const allowedPost = await fetch(`${baseUrl}/api/v1/supply/crisis/simulate?mode=competition`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: allowedOrigin
        },
        body: JSON.stringify(validCrisisScenario())
      });
      assert.equal(allowedPost.status, 200);
      assert.equal(allowedPost.headers.get("access-control-allow-origin"), allowedOrigin);

      const unlistedPreflight = await fetch(`${baseUrl}/api/v1/supply/plan`, {
        method: "OPTIONS",
        headers: { Origin: unlistedOrigin }
      });
      assert.equal(unlistedPreflight.status, 403);
      assert.equal(unlistedPreflight.headers.get("access-control-allow-origin"), null);

      const unlistedGet = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: unlistedOrigin }
      });
      assert.equal(unlistedGet.status, 200);
      assert.equal(unlistedGet.headers.get("access-control-allow-origin"), null);

      const noOriginPreflight = await fetch(`${baseUrl}/api/health`, { method: "OPTIONS" });
      assert.equal(noOriginPreflight.status, 204);
      assert.equal(noOriginPreflight.headers.get("access-control-allow-origin"), null);
    });
  } finally {
    if (previousCorsOrigin === undefined) {
      delete process.env.CORS_ORIGIN;
    } else {
      process.env.CORS_ORIGIN = previousCorsOrigin;
    }
  }
});

test("API baseline cache isolates modes and resists mutation across crisis simulations", async () => {
  await withServer(async (baseUrl) => {
    const compBefore = await fetch(`${baseUrl}/api/v1/supply/plan?mode=competition`);
    const compBeforeJson = await compBefore.json() as { datasetMode: string; assessments: Array<{ inventoryId: string; onHandUnits: number }> };
    const stdBefore = await fetch(`${baseUrl}/api/v1/supply/plan?mode=standard`);
    const stdBeforeJson = await stdBefore.json() as { datasetMode: string; assessments: unknown[] };

    assert.equal(compBeforeJson.datasetMode, "competition");
    assert.equal(compBeforeJson.assessments.length, 9);
    assert.equal(stdBeforeJson.datasetMode, "standard");
    assert.equal(stdBeforeJson.assessments.length, 100);

    const crisisResponse = await fetch(`${baseUrl}/api/v1/supply/crisis/simulate?mode=competition`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        demandIncreasePercent: 60,
        supplierDelayDays: 7,
        inventoryReductionPercent: 40,
        transportDisruption: "blocked",
        closedFacilityId: "facility-a"
      })
    });
    assert.equal(crisisResponse.status, 200);

    const compAfter = await fetch(`${baseUrl}/api/v1/supply/plan?mode=competition`);
    const compAfterJson = await compAfter.json() as { datasetMode: string; assessments: Array<{ inventoryId: string; onHandUnits: number }> };
    assert.equal(compAfterJson.assessments.find((a) => a.inventoryId === "inventory-facility-a-medicine-x")?.onHandUnits, 5);
    assert.equal(compAfterJson.assessments.find((a) => a.inventoryId === "inventory-facility-b-medicine-x")?.onHandUnits, 100);
  });
});
