import type { CsvNormalizeInput, Env, JsonRepairInput, PiiRedactInput } from "../types.js";
import type { ScrubStore } from "../storage/d1.js";
import { redactPiiAndSecrets } from "../engines/pii-redactor.js";
import { repairJson } from "../engines/json-repair.js";
import { normalizeCsv } from "../engines/csv-normalize.js";
import {
  enforceX402Payment,
  sanitizeVerifyReason,
  type X402RouteSpec,
} from "../x402/middleware.js";
import { claimUsdcApiKey } from "../keys/usdc-keys.js";
import { POLAR_CHECKOUT_URL } from "../keys/polar-keys.js";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOL_ALIASES: Record<string, string> = {
  scrubfix_info: "get_scrubfix_info",
};

const MCP_TOOLS = [
  {
    name: "get_scrubfix_info",
    title: "Get ScrubFix Info & Pricing",
    description:
      "Free tool returning ScrubFix capabilities, live pricing in Base & Solana USDC (x402 v1/v2 or prepaid sf_live_ API key), Polar.sh card credits, and storefront links. Returns JSON with name, version, paidTools, storefronts, and paymentMethods; never fails on valid JSON-RPC calls.",
    inputSchema: { type: "object", properties: {} },
    annotations: { title: "Get ScrubFix Info & Pricing", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "claim_usdc_api_key",
    title: "Claim Prepaid Base USDC API Key",
    description:
      "Free tool to claim or top up a self-serve prepaid API key from a Base Mainnet USDC transfer (>= $0.10 USDC) for clients without an x402 wallet. Returns JSON with ok, apiKey (sf_live_...), and balanceMicroUsdc; returns isError=true if txHash is invalid, already claimed, or below $0.10 USDC.",
    inputSchema: {
      type: "object",
      required: ["txHash"],
      properties: {
        txHash: {
          type: "string",
          description: "Base Mainnet 0x transaction hash (66-char hex) of a confirmed USDC transfer (>= $0.10) to ScrubFix PAY_TO_ADDRESS.",
        },
        apiKey: {
          type: "string",
          description: "Optional existing sf_live_... API key to top up instead of issuing a new key.",
        },
      },
    },
    annotations: { title: "Claim Prepaid Base USDC API Key", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "redact_pii_secrets",
    title: "Redact PII and API Secrets",
    description:
      "Paid ($0.001 USDC via x402 or X-API-Key). Deterministically redacts API keys, PEM private keys, JWTs, hex secrets, Luhn-verified credit cards, SSNs, IBANs, emails, phones, and IPv4 addresses. Returns JSON with redactedText, redactionCount, riskLevel, and findings[]; returns HTTP 402 if unpaid.",
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string", description: "Raw text, logs, or prompt content to scan and redact PII/secrets from." },
        mode: {
          type: "string",
          enum: ["mask", "placeholder", "hash"],
          default: "placeholder",
          description: "Replacement strategy: 'placeholder' (e.g. [REDACTED_EMAIL]), 'mask' (partial stars), or 'hash' (SHA-256 prefix).",
        },
        categories: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of detector categories to limit redaction (e.g. ['email', 'api_key', 'credit_card']).",
        },
      },
    },
    annotations: { title: "Redact PII and API Secrets", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "repair_json",
    title: "Repair Malformed LLM JSON",
    description:
      "Paid ($0.001 USDC via x402 or X-API-Key). Repairs broken LLM/tool JSON: strips markdown fences/prose & comments, converts Python True/False/None, NaN/Infinity, single quotes, unquoted keys, trailing commas, raw newlines, and unbalanced brackets; optionally validates schema. Returns JSON with repaired, parsed, fixesApplied[], and valid; returns HTTP 402 if unpaid.",
    inputSchema: {
      type: "object",
      required: ["raw"],
      properties: {
        raw: { type: "string", description: "Malformed JSON text (optionally wrapped in markdown fences or prose) to repair." },
        schema: { type: "object", description: "Optional JSON Schema object to validate the repaired JSON value against." },
      },
    },
    annotations: { title: "Repair Malformed LLM JSON", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "normalize_csv",
    title: "Normalize Messy CSV/TSV to JSON",
    description:
      "Paid ($0.002 USDC via x402 or X-API-Key). Parses messy CSV/TSV/semicolon/pipe files (RFC-4180, quoted newlines, BOM), deduplicates headers, pads/trims ragged rows, optionally coerces types, and returns JSON rows + clean CSV. Returns HTTP 402 if unpaid.",
    inputSchema: {
      type: "object",
      required: ["csv"],
      properties: {
        csv: { type: "string", description: "Raw CSV/TSV/semicolon/pipe text content to parse and normalize." },
        delimiter: { type: "string", description: "Optional field delimiter character (auto-detected if omitted, e.g. ',', ';', '\\t')." },
        trimCells: { type: "boolean", default: true, description: "Trim leading and trailing whitespace around cell values (default true)." },
        dropEmptyRows: { type: "boolean", default: true, description: "Drop completely blank rows from the output (default true)." },
        coerceTypes: { type: "boolean", default: false, description: "Convert numeric/boolean strings to native JSON numbers/booleans (default false)." },
      },
    },
    annotations: { title: "Normalize Messy CSV/TSV to JSON", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const TOOL_ROUTE_MAP: Record<string, string> = {
  redact_pii_secrets: "/v1/scrub/pii",
  repair_json: "/v1/repair/json",
  normalize_csv: "/v1/normalize/csv",
};

function rpcOk(
  id: string | number | null | undefined,
  result: unknown,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extraHeaders },
  });
}

function rpcErr(
  id: string | number | null | undefined,
  code: number,
  message: string,
  status = 200
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }),
    { status, headers: { "Content-Type": "application/json; charset=utf-8" } }
  );
}

export async function handleMcpRequest(
  request: Request,
  env: Env,
  store: ScrubStore,
  paidRoutes: Record<string, X402RouteSpec>,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  let body: JsonRpcRequest;
  try {
    body = (await request.json()) as JsonRpcRequest;
  } catch {
    return rpcErr(null, -32700, "Parse error: invalid JSON", 400);
  }

  if (body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcErr(body.id, -32600, "Invalid JSON-RPC 2.0 request", 400);
  }

  if (body.method === "initialize") {
    return rpcOk(body.id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: {
        name: env.APP_NAME || "ScrubFix",
        version: env.APP_VERSION || "0.1.1",
      },
    });
  }

  if (body.method === "ping") return rpcOk(body.id, {});
  if (body.method === "tools/list") return rpcOk(body.id, { tools: MCP_TOOLS });

  if (body.method === "tools/call") {
    const params = body.params ?? {};
    const rawToolName = String(params.name ?? "");
    const toolName = TOOL_ALIASES[rawToolName] ?? rawToolName;
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    if (toolName === "get_scrubfix_info") {
      await store.recordMetric("/mcp:get_scrubfix_info", "free");
      return rpcOk(body.id, {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                name: env.APP_NAME || "ScrubFix",
                version: env.APP_VERSION || "0.1.1",
                brandPortal: "https://digitalfuture.cloud.run",
                network: env.X402_NETWORK || "eip155:8453",
                asset: "USDC",
                payTo: env.PAY_TO_ADDRESS || "",
                paidTools: {
                  redact_pii_secrets: "$0.001",
                  repair_json: "$0.001",
                  normalize_csv: "$0.002",
                },
                cardPaymentUrl: POLAR_CHECKOUT_URL,
                storefronts: {
                  "agensiSkill": {
                    "name": "PII Redactor, JSON Repair and CSV Normalizer",
                    "priceUsd": 0,
                    "url": "https://www.agensi.io/skills/pii-redactor-json-repair-and-csv-normalizer"
                  },
                  "agensiBundle": {
                    "name": "Complete AI Agent Security & SEC Data Bundle",
                    "priceUsd": 15,
                    "savingsPct": 29,
                    "url": "https://www.agensi.io/bundles/complete-ai-agent-security-sec-data-bundle"
                  },
                  "apifyActor": {
                    "name": "ScrubFix PII, JSON & CSV",
                    "pricePerEventUsd": 0.01,
                    "url": "https://apify.com/digitalfuture/scrubfix-pii-json-csv"
                  },
                  "creatorStorefront": "https://www.agensi.io/creators/digitalfuture"
                },
                paymentMethods: [
                  "x402 v2 / v1 (Base USDC eip155:8453 & Solana USDC solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp) via PAYMENT-SIGNATURE / X-PAYMENT or MCP params._meta['x402/payment']",
                  "Prepaid Base USDC API Key (X-API-Key: sf_live_... via claim_usdc_api_key)",
                  `Card / Apple Pay Prepaid Key (X-API-Key: DF_LIVE_-... via ${POLAR_CHECKOUT_URL} — works across all 8 DigitalFuture services)`,
                ],
                prepaidApiKeys: {
                  prefix: "sf_live_",
                  minDepositUsd: 0.1,
                  claimTool: "claim_usdc_api_key",
                },
              },
              null,
              2
            ),
          },
        ],
      });
    }

    if (toolName === "claim_usdc_api_key") {
      const claim = await claimUsdcApiKey(
        {
          txHash: typeof args.txHash === "string" ? args.txHash : undefined,
          apiKey: typeof args.apiKey === "string" ? args.apiKey : undefined,
        },
        env,
        store,
        fetchFn
      );
      await store.recordMetric("/mcp:claim_usdc_api_key", claim.ok ? "free" : "error");
      return rpcOk(body.id, {
        isError: !claim.ok,
        content: [{ type: "text", text: JSON.stringify(claim, null, 2) }],
      });
    }

    const mappedRoute = TOOL_ROUTE_MAP[toolName];
    const baseSpec = mappedRoute ? paidRoutes[mappedRoute] : undefined;
    if (!baseSpec) {
      return rpcErr(body.id, -32601, `Unknown MCP tool: ${toolName}`);
    }

    const spec: X402RouteSpec = {
      ...baseSpec,
      path: `/mcp#${toolName}`,
      description: `ScrubFix MCP tool ${toolName}`,
    };

    const rpcMeta =
      params._meta && typeof params._meta === "object"
        ? (params._meta as Record<string, unknown>)
        : undefined;
    const pay = await enforceX402Payment(request, spec, env, fetchFn, { store, rpcMeta });
    if (!pay.allowed && pay.response402) {
      if (pay.verifyRejected) {
        const reason = sanitizeVerifyReason(pay.verifyReason);
        await store.recordMetric(`/mcp:${toolName}:verify_rejected:${reason}`, "error");
      } else {
        await store.recordMetric(`/mcp:${toolName}`, "challenge_402");
      }
      return pay.response402;
    }

    let result: unknown;
    try {
      if (toolName === "redact_pii_secrets") {
        result = redactPiiAndSecrets(args as unknown as PiiRedactInput);
      } else if (toolName === "repair_json") {
        result = repairJson(args as unknown as JsonRepairInput);
      } else {
        result = normalizeCsv(args as unknown as CsvNormalizeInput);
      }
    } catch (err) {
      await store.recordMetric(`/mcp:${toolName}`, "error");
      return rpcErr(body.id, -32000, err instanceof Error ? err.message : "Tool execution failed");
    }

    const extraHeaders: Record<string, string> = {};
    if (pay.paid && pay.settle) {
      const settled = await pay.settle();
      if (settled.paymentResponseHeader) {
        extraHeaders["PAYMENT-RESPONSE"] = settled.paymentResponseHeader;
      }
      if (settled.remainingBalanceMicroUsdc !== undefined) {
        extraHeaders["X-ScrubFix-Balance-MicroUsdc"] = String(settled.remainingBalanceMicroUsdc);
      }
      const metricRoute = pay.paymentMethod === "api_key" ? `/mcp:${toolName}:key` : `/mcp:${toolName}`;
      await store.recordMetric(metricRoute, "paid", settled.ok ? spec.priceMicroUsdc : 0);
    } else {
      await store.recordMetric(`/mcp:${toolName}`, "free");
    }

    return rpcOk(
      body.id,
      { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] },
      extraHeaders
    );
  }

  return rpcErr(body.id, -32601, `Method not found: ${body.method}`);
}
