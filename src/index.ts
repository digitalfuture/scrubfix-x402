import { redactPiiAndSecrets } from "./engines/pii-redactor.js";
import { repairJson } from "./engines/json-repair.js";
import { normalizeCsv } from "./engines/csv-normalize.js";
import { claimUsdcApiKey, extractApiKey, lookupApiKeyBalance } from "./keys/usdc-keys.js";
import { D1PolarBillingStore, isPolarApiKey, resolvePolarApiKey } from "./keys/polar-keys.js";
import { handleMcpRequest } from "./mcp/handler.js";
import { getStore, type ScrubStore } from "./storage/d1.js";
import type { CsvNormalizeInput, Env, JsonRepairInput, PiiRedactInput } from "./types.js";
import {
  buildAgentCard,
  buildLlmsTxt,
  buildX402DiscoveryJson,
  renderLandingHtml,
} from "./web/landing.js";
import {
  enforceX402Payment,
  sanitizeVerifyReason,
  type X402RouteSpec,
} from "./x402/middleware.js";

export const PAID_ROUTES: Record<string, X402RouteSpec> = {
  "/v1/scrub/pii": {
    path: "/v1/scrub/pii",
    method: "POST",
    priceMicroUsdc: 1000,
    description:
      "Deterministically redact API keys, PEM private keys, JWTs, hex secrets, Luhn-verified credit cards, SSNs, IBANs, emails, phones, and IPv4 addresses.",
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string" },
        mode: { type: "string", enum: ["mask", "placeholder", "hash"], default: "placeholder" },
        categories: { type: "array", items: { type: "string" } },
      },
    },
    outputExample: {
      redactedText: "Email [REDACTED_EMAIL]",
      mode: "placeholder",
      totalRedactions: 1,
      categoriesFound: ["email"],
      riskLevel: "medium",
    },
  },
  "/v1/repair/json": {
    path: "/v1/repair/json",
    method: "POST",
    priceMicroUsdc: 1000,
    description:
      "Repair broken LLM/tool JSON (markdown fences, prose, comments, Python True/False/None, NaN/Infinity, single quotes, unquoted keys, trailing commas, unbalanced delimiters) with optional schema validation.",
    inputSchema: {
      type: "object",
      required: ["raw"],
      properties: {
        raw: { type: "string" },
        schema: { type: "object" },
      },
    },
    outputExample: {
      valid: true,
      repairedJson: "{\n  \"ok\": true\n}",
      repairsApplied: ["removed_trailing_commas"],
      schemaValid: null,
    },
  },
  "/v1/normalize/csv": {
    path: "/v1/normalize/csv",
    method: "POST",
    priceMicroUsdc: 2000,
    description:
      "Normalize messy RFC-4180 CSV/TSV/semicolon/pipe data: auto-detect delimiter, handle quoted newlines & UTF-8 BOM, deduplicate headers, pad/trim ragged rows, optional type coercion.",
    inputSchema: {
      type: "object",
      required: ["csv"],
      properties: {
        csv: { type: "string" },
        delimiter: { type: "string" },
        trimCells: { type: "boolean", default: true },
        dropEmptyRows: { type: "boolean", default: true },
        coerceTypes: { type: "boolean", default: false },
      },
    },
    outputExample: {
      delimiter: ",",
      headers: ["id", "name"],
      rowCount: 1,
      columnCount: 2,
      rows: [{ id: "1", name: "Alice" }],
      normalizedCsv: "id,name\n1,Alice",
    },
  },
};

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE, X-PAYMENT, Authorization, X-API-Key",
    "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-ScrubFix-Balance-MicroUsdc",
  };
}

function jsonRes(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(), ...extra },
  });
}

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(corsHeaders())) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export interface HandlerDeps {
  store?: ScrubStore;
  fetchFn?: typeof fetch;
}

export async function handleRequest(
  request: Request,
  env: Env,
  deps: HandlerDeps = {}
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  const url = new URL(request.url);
  const baseUrl = `${url.protocol}//${url.host}`;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const store = deps.store ?? getStore(env.DB);
  const fetchFn = deps.fetchFn ?? fetch;

  if (request.method === "GET" && path === "/") {
    return new Response(renderLandingHtml(baseUrl, env), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", ...corsHeaders() },
    });
  }

  if (request.method === "GET" && path === "/.well-known/agent.json") {
    return jsonRes(buildAgentCard(baseUrl, env));
  }

  if (request.method === "GET" && path === "/favicon.ico") {
    const bytes = Uint8Array.from(atob("AAABAAEAEBAAAAEAIACKAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAAQAAAAEAgGAAAAH/P/YQAAAFFJREFUeNpjUNZ1+k8JZgAR3PziZGHaG2Cx9wcYk2UATDM+Q3AagK4ZlyFYDcCmAZchGAagK3z04gMY4zKE+gZQ7AWqBCJVopEqCYm+eYESDAA40KQwEmzfKgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    return withCors(new Response(bytes, { status: 200, headers: { "Content-Type": "image/x-icon", "Cache-Control": "public, max-age=86400" } }));
  }

  if (request.method === "GET" && path === "/.well-known/x402.json") {
    return jsonRes(buildX402DiscoveryJson(baseUrl, Object.values(PAID_ROUTES), env));
  }

  if (request.method === "GET" && path === "/.well-known/paidbybots-claim.txt") {
    return withCors(
      new Response("paidbybots-claim: c5baa9d1396e31fcab4143c5396ed001d582747e8aaea1840074164498fea83b\n", {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      })
    );
  }

  if (request.method === "GET" && path === "/.well-known/x402") {
    return jsonRes({
      version: 1,
      resources: Object.values(PAID_ROUTES).map((r) => `${baseUrl}${r.path}`),
    });
  }

  if (request.method === "GET" && path === "/openapi.json") {
    const paths: Record<string, Record<string, unknown>> = {};
    for (const r of Object.values(PAID_ROUTES)) {
      paths[r.path] = {
        [r.method.toLowerCase()]: {
          operationId: r.path.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9]+/g, "_"),
          summary: r.description.slice(0, 100),
          description: r.description,
          requestBody: {
            required: true,
            content: { "application/json": { schema: r.inputSchema } },
          },
          responses: {
            "200": {
              description: "Successful execution",
              content: { "application/json": { schema: { type: "object" }, example: r.outputExample } },
            },
            "402": { description: "Payment Required (x402 v2 Base Mainnet USDC)" },
          },
          "x-payment-info": {
            protocols: [{ x402: {} }],
            price: { mode: "fixed", currency: "USD", amount: (r.priceMicroUsdc / 1_000_000).toFixed(3) },
          },
        },
      };
    }
    return jsonRes({
      openapi: "3.1.0",
      info: {
        title: env.APP_NAME || "ScrubFix",
        version: env.APP_VERSION || "0.1.0",
        description: "Deterministic PII/secret redactor, broken JSON repair & RFC-4180 CSV normalizer.",
        contact: { name: "DigitalFuture", email: "contact@pulauberapi.workers.dev", url: "https://github.com/digitalfuture" },
      },
      servers: [{ url: baseUrl }],
      paths,
    });
  }

  if (request.method === "GET" && path === "/llms.txt") {
    return new Response(buildLlmsTxt(baseUrl, env), {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", ...corsHeaders() },
    });
  }

  if (request.method === "GET" && path === "/health") {
    const metrics = await store.getMetricsSummary();
    return jsonRes({
      ok: true,
      service: env.APP_NAME || "ScrubFix",
      version: env.APP_VERSION || "0.1.0",
      x402Enabled: env.X402_ENABLED !== "false",
      network: env.X402_NETWORK || "eip155:8453",
      storage: env.DB ? "d1" : "memory",
      metrics,
      timestamp: new Date().toISOString(),
    });
  }

  if (request.method === "POST" && path === "/v1/keys/claim") {
    let body: { txHash?: string; apiKey?: string };
    try {
      body = (await request.json()) as { txHash?: string; apiKey?: string };
    } catch {
      return jsonRes({ error: "Invalid JSON body" }, 400);
    }
    const claim = await claimUsdcApiKey(body, env, store, fetchFn);
    await store.recordMetric("/v1/keys/claim", claim.ok ? "free" : "error");
    return jsonRes(claim, claim.status);
  }

  if (request.method === "GET" && path === "/v1/keys/balance") {
    const apiKey = extractApiKey(request);
    if (!apiKey) {
      return jsonRes({ error: "Provide X-API-Key: sf_live_... or DF_LIVE_-... or Authorization: Bearer sf_live_..." }, 401);
    }
    let rec = null;
    if (isPolarApiKey(apiKey)) {
      const billingStore = env.BILLING_DB ? new D1PolarBillingStore(env.BILLING_DB) : store;
      const resolved = await resolvePolarApiKey(apiKey, billingStore, fetchFn);
      if (!resolved.ok || !resolved.record) {
        return jsonRes({ error: "API key not found or inactive.", reason: resolved.reason || "api_key_invalid" }, 404);
      }
      rec = resolved.record;
    } else {
      rec = await lookupApiKeyBalance(apiKey, store);
    }
    if (!rec) return jsonRes({ error: "API key not found" }, 404);
    await store.recordMetric("/v1/keys/balance", "free");
    return jsonRes({
      keyPrefix: rec.keyPrefix,
      balanceMicroUsdc: rec.balanceMicroUsdc,
      balanceUsd: Number((rec.balanceMicroUsdc / 1e6).toFixed(6)),
      totalDepositedMicroUsdc: rec.totalDepositedMicroUsdc,
      totalDepositedUsd: Number((rec.totalDepositedMicroUsdc / 1e6).toFixed(6)),
      totalSpentMicroUsdc: rec.totalSpentMicroUsdc,
      totalSpentUsd: Number((rec.totalSpentMicroUsdc / 1e6).toFixed(6)),
      callsCount: rec.callsCount,
      createdAt: rec.createdAt,
      lastUsedAt: rec.lastUsedAt,
    });
  }

  if (request.method === "POST" && path === "/mcp") {
    return withCors(await handleMcpRequest(request, env, store, PAID_ROUTES, fetchFn));
  }

  // Free capped demo endpoint (max 2,000 chars)
  if (request.method === "POST" && path === "/demo/scrub") {
    let body: PiiRedactInput;
    try {
      body = (await request.json()) as PiiRedactInput;
    } catch {
      return jsonRes({ error: "Invalid JSON body" }, 400);
    }
    if (typeof body.text !== "string") {
      return jsonRes({ error: "Field 'text' must be a string" }, 400);
    }
    if (body.text.length > 2000) {
      return jsonRes(
        {
          error:
            "Free demo is limited to 2,000 characters. Use paid POST /v1/scrub/pii ($0.001 USDC) via x402 or prepaid sf_live_ API key.",
        },
        400
      );
    }
    const result = redactPiiAndSecrets(body);
    await store.recordMetric("/demo/scrub", "free");
    return jsonRes({ demo: true, ...result });
  }

  const paidSpec = PAID_ROUTES[path];
  if (paidSpec && request.method === paidSpec.method) {
    const pay = await enforceX402Payment(request, paidSpec, env, fetchFn, { store });
    if (!pay.allowed && pay.response402) {
      if (pay.verifyRejected) {
        const reason = sanitizeVerifyReason(pay.verifyReason);
        await store.recordMetric(`${path}:verify_rejected:${reason}`, "error");
      } else {
        await store.recordMetric(path, "challenge_402");
      }
      return withCors(pay.response402);
    }

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonRes({ error: "Invalid JSON body (not charged)" }, 400);
    }

    let result: unknown;
    try {
      if (path === "/v1/scrub/pii") {
        result = redactPiiAndSecrets(body as unknown as PiiRedactInput);
      } else if (path === "/v1/repair/json") {
        result = repairJson(body as unknown as JsonRepairInput);
      } else {
        result = normalizeCsv(body as unknown as CsvNormalizeInput);
      }
    } catch (err) {
      await store.recordMetric(path, "error");
      return jsonRes({ error: err instanceof Error ? err.message : "Processing error (not charged)" }, 400);
    }

    const extra: Record<string, string> = {};
    if (pay.paid && pay.settle) {
      const settled = await pay.settle();
      if (settled.paymentResponseHeader) extra["PAYMENT-RESPONSE"] = settled.paymentResponseHeader;
      if (settled.remainingBalanceMicroUsdc !== undefined) {
        extra["X-ScrubFix-Balance-MicroUsdc"] = String(settled.remainingBalanceMicroUsdc);
      }
      const metricRoute = pay.paymentMethod === "api_key" ? `${path}:key` : path;
      await store.recordMetric(metricRoute, "paid", settled.ok ? paidSpec.priceMicroUsdc : 0);
    } else {
      await store.recordMetric(path, "free");
    }

    return jsonRes(result, 200, extra);
  }

  return jsonRes({ error: "Not found", discovery: `${baseUrl}/.well-known/x402.json` }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
