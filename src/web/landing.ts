import type { Env } from "../types.js";
import type { X402RouteSpec } from "../x402/middleware.js";

export function buildAgentCard(origin: string, env: Env): Record<string, unknown> {
  return {
    name: env.APP_NAME || "ScrubFix",
    description:
      "100% deterministic PII/secret redactor, broken LLM JSON repair, and RFC-4180 CSV normalizer for AI agents. Zero external APIs, zero data retention. Pay per call via x402 (USDC on Base) or prepaid sf_live_ API key.",
    url: origin,
    version: env.APP_VERSION || "0.1.0",
    protocols: {
      mcp: `${origin}/mcp`,
      prepaidUsdcApiKeys: {
        claim: `${origin}/v1/keys/claim`,
        balance: `${origin}/v1/keys/balance`,
        payTo: env.PAY_TO_ADDRESS || "",
        minDepositUsd: 0.1,
      },
      x402: {
        version: 2,
        discovery: `${origin}/.well-known/x402.json`,
        network: env.X402_NETWORK || "eip155:8453",
        asset: env.X402_ASSET || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      },
    },
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    skills: [
      {
        id: "redact-pii",
        name: "PII & Secret Redactor",
        endpoint: `${origin}/v1/scrub/pii`,
        priceUsd: 0.001,
      },
      {
        id: "repair-json",
        name: "Broken JSON Repair & Schema Validator",
        endpoint: `${origin}/v1/repair/json`,
        priceUsd: 0.001,
      },
      {
        id: "normalize-csv",
        name: "RFC-4180 CSV/TSV Normalizer",
        endpoint: `${origin}/v1/normalize/csv`,
        priceUsd: 0.002,
      },
    ],
  };
}

export function buildX402DiscoveryJson(
  origin: string,
  routes: X402RouteSpec[],
  env: Env
): Record<string, unknown> {
  return {
    x402Version: 2,
    provider: {
      name: env.APP_NAME || "ScrubFix",
      website: origin,
      repository: "https://github.com/digitalfuture/scrubfix-x402",
      mcp: `${origin}/mcp`,
      agentCard: `${origin}/.well-known/agent.json`,
      tags: ["pii", "redaction", "secrets", "json", "repair", "csv", "data-hygiene", "x402"],
    },
    facilitator: env.X402_FACILITATOR_URL || "https://facilitator.payai.network",
    payTo: env.PAY_TO_ADDRESS || "0x0000000000000000000000000000000000000000",
    network: env.X402_NETWORK || "eip155:8453",
    asset: env.X402_ASSET || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    endpoints: routes.map((r) => ({
      url: `${origin}${r.path}`,
      method: r.method,
      priceUsd: (r.priceMicroUsdc / 1_000_000).toFixed(3),
      amount: String(r.priceMicroUsdc),
      description: r.description,
    })),
  };
}

export function buildLlmsTxt(origin: string, env: Env): string {
  const network = env.X402_NETWORK || "eip155:8453";
  return `# ScrubFix — Deterministic PII/Secret Redactor, JSON Repair & CSV Normalizer

> 100% deterministic edge data-hygiene API for AI agents. Zero LLM calls, zero external APIs, zero data retention. Pay per call via x402 (USDC on Base, ${network}) or prepaid sf_live_ API key.

## Machine Discovery
- x402 Discovery Manifest: ${origin}/.well-known/x402.json
- A2A Agent Card: ${origin}/.well-known/agent.json
- Remote MCP Server (Streamable HTTP JSON-RPC 2.0): ${origin}/mcp
- Health & Metrics: ${origin}/health

## Paid Endpoints (x402 v2 — USDC on Base)
- POST ${origin}/v1/scrub/pii ($0.001 USDC): Redact API keys, private keys, JWTs, hex secrets, Luhn-verified credit cards, SSNs, IBANs, emails, phones, and IPv4 addresses (mask | placeholder | hash).
- POST ${origin}/v1/repair/json ($0.001 USDC): Repair broken LLM/tool JSON (markdown fences, prose, comments, Python booleans/None, NaN/Infinity, single quotes, unquoted keys, trailing commas, unbalanced brackets) + optional schema validation.
- POST ${origin}/v1/normalize/csv ($0.002 USDC): Normalize messy RFC-4180 CSV/TSV/semicolon/pipe data (auto-delimiter, quoted newlines, BOM, dedupe headers, pad/trim ragged rows, optional type coercion).

## Self-Serve Base USDC Prepaid API Keys (No x402 Wallet Required)
- Send >= $0.10 USDC on Base Mainnet to ${env.PAY_TO_ADDRESS || "PAY_TO_ADDRESS"}
- POST ${origin}/v1/keys/claim with {"txHash":"0x..."} (or MCP tool claim_usdc_api_key) to receive an instant sf_live_... key
- Pass X-API-Key: sf_live_... on any paid REST or MCP request
- GET ${origin}/v1/keys/balance to check remaining micro-USDC balance

## Free Demo Endpoint
- POST ${origin}/demo/scrub (Free, capped at 2,000 chars): Preview PII/secret redaction without payment.
`;
}

export function renderLandingHtml(origin: string, env: Env): string {
  const version = env.APP_VERSION || "0.1.0";
  const network = env.X402_NETWORK || "eip155:8453";
  const payTo = env.PAY_TO_ADDRESS || "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ScrubFix — Deterministic PII Redactor, JSON Repair &amp; CSV Normalizer</title>
  <style>
    :root { --bg: #0b0f17; --card: #121826; --border: #232d42; --text: #e6edf7; --muted: #94a3b8; --accent: #38bdf8; --ok: #22c55e; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.55; }
    .wrap { max-width: 960px; margin: 0 auto; padding: 40px 20px 80px; }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: rgba(56,189,248,0.12); color: var(--accent); border: 1px solid rgba(56,189,248,0.3); }
    h1 { font-size: 2.2rem; margin: 14px 0 8px; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: 1.05rem; max-width: 760px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 14px; margin: 28px 0; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 18px; }
    .card h3 { margin: 0 0 6px; font-size: 1rem; }
    .price { color: var(--ok); font-weight: 700; font-size: 0.9rem; margin-bottom: 8px; }
    .card p { margin: 0; color: var(--muted); font-size: 0.88rem; }
    code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    pre { background: #070a10; border: 1px solid var(--border); border-radius: 10px; padding: 14px; overflow-x: auto; font-size: 0.84rem; color: #cbd5e1; }
    textarea { width: 100%; min-height: 130px; background: #070a10; color: var(--text); border: 1px solid var(--border); border-radius: 10px; padding: 12px; font-family: ui-monospace, monospace; font-size: 0.85rem; }
    button { margin-top: 10px; background: var(--accent); color: #05111d; border: 0; border-radius: 8px; padding: 10px 18px; font-weight: 700; cursor: pointer; }
    button:hover { filter: brightness(1.08); }
    .links { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 18px; }
    .links a { color: var(--accent); text-decoration: none; font-size: 0.9rem; border: 1px solid var(--border); padding: 6px 12px; border-radius: 8px; background: var(--card); }
    #out { margin-top: 14px; display: none; }
  </style>
</head>
<body>
  <div class="wrap">
    <span class="badge">x402 v2 · USDC on Base (${network}) · MCP Ready · v${version}</span>
    <h1>ScrubFix</h1>
    <p class="sub">100% deterministic edge data-hygiene API for AI agents: redact PII &amp; leaked secrets before calling LLMs, repair broken JSON outputs, and normalize messy RFC-4180 CSV/TSV files. Zero external APIs, zero data retention.</p>

    <div style="margin: 20px 0; padding: 18px 20px; border: 1px solid #334155; border-radius: 12px; background: rgba(15, 23, 42, 0.85); color: #e2e8f0;">
      <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:14px;">
        <div style="max-width:560px;">
          <div style="font-size:16px; font-weight:700; color:#f8fafc; margin-bottom:4px;">Buy Prepaid API Credits by Card ($5 / $10 / $20)</div>
          <div style="font-size:13px; color:#94a3b8; line-height:1.45;">No crypto wallet needed. Pay with Visa, Mastercard, or Apple Pay via Polar.sh and get an instant <code style="color:#7dd3fc;">X-API-Key: DF_LIVE_-...</code> key valid across all 8 DigitalFuture API &amp; Remote MCP services (1,000–20,000 calls, never expires).</div>
        </div>
        <a href="https://buy.polar.sh/polar_cl_FJa66QZyMpP1QpVxGxYcrYiz4Qd4GBmGywNSV1uySi6" target="_blank" rel="noopener" style="display:inline-block; padding:10px 18px; border-radius:8px; background:#38bdf8; color:#0f172a; font-weight:700; font-size:14px; text-decoration:none; white-space:nowrap;">Buy Credits by Card →</a>
      </div>
    </div>

    <div class="links">
      <a href="/.well-known/x402.json">x402.json</a>
      <a href="/.well-known/agent.json">A2A agent.json</a>
      <a href="/llms.txt">llms.txt</a>
      <a href="/health">Health &amp; Metrics</a>
      <a href="https://github.com/digitalfuture/scrubfix-x402">GitHub</a>
      <a href="https://serverdex.io/server/io-github-digitalfuture-scrubfix-x402?utm_source=badge">Serverdex</a>
    </div>

    <div class="grid">
      <div class="card">
        <h3>POST /v1/scrub/pii</h3>
        <div class="price">$0.001 USDC / call</div>
        <p>Redacts API keys, PEM keys, JWTs, hex secrets, Luhn credit cards, SSNs, IBANs, emails, phones &amp; IPv4s in mask, placeholder, or hash mode.</p>
      </div>
      <div class="card">
        <h3>POST /v1/repair/json</h3>
        <div class="price">$0.001 USDC / call</div>
        <p>Strips fences &amp; comments, fixes Python literals, single quotes, unquoted keys, trailing commas, raw newlines &amp; unbalanced brackets.</p>
      </div>
      <div class="card">
        <h3>POST /v1/normalize/csv</h3>
        <div class="price">$0.002 USDC / call</div>
        <p>Auto-detects delimiter (<code>,</code> <code>;</code> <code>tab</code> <code>|</code>), handles quoted newlines &amp; BOM, deduplicates headers, pads ragged rows.</p>
      </div>
    </div>

    <h2>Connect via MCP (Streamable HTTP)</h2>
    <pre>POST ${origin}/mcp
Content-Type: application/json

{"jsonrpc":"2.0","id":1,"method":"tools/list"}</pre>

    <h2>No x402 Wallet? Self-Serve Base USDC Prepaid API Keys</h2>
    <pre># 1. Send &gt;= $0.10 USDC on Base Mainnet to: ${payTo}
# 2. Claim an instant API key:
curl -X POST ${origin}/v1/keys/claim -H "Content-Type: application/json" -d '{"txHash":"0xYOUR_BASE_TX_HASH"}'
# 3. Pass X-API-Key: sf_live_... on any /v1/* or /mcp request</pre>

    <h2 id="demo">Live Demo — Free PII &amp; Secret Redactor (max 2,000 chars)</h2>
    <textarea id="demoInput">Contact alice@example.com or (415) 555-0199. Key=sk-proj-1234567890abcdefghijklmnop SSN: 123-45-6789</textarea>
    <button onclick="runDemo()">Scrub Text (Free Demo)</button>
    <pre id="out"></pre>

    <div style="margin-top:42px;padding-top:20px;border-top:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;">
      <span style="color:var(--muted);font-size:0.85rem;">Listed in Official MCP Registry (<code>io.github.digitalfuture/scrubfix-x402</code>)</span>
      <a href="https://glama.ai/mcp/connectors/io.github.digitalfuture/scrubfix-x402"><img src="https://glama.ai/mcp/connectors/io.github.digitalfuture/scrubfix-x402/badges/score.svg" alt="ScrubFix MCP connector on Glama" loading="lazy" /></a>
    </div>
  </div>
  <script>
    async function runDemo() {
      const out = document.getElementById("out");
      out.style.display = "block";
      out.textContent = "Scrubbing...";
      try {
        const text = document.getElementById("demoInput").value;
        const res = await fetch("/demo/scrub", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, mode: "placeholder" })
        });
        out.textContent = JSON.stringify(await res.json(), null, 2);
      } catch (e) {
        out.textContent = "Error: " + e.message;
      }
    }
  </script>
</body>
</html>`;
}
