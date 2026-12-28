import test from "node:test";
import assert from "node:assert/strict";
import { handleRequest } from "../src/index.js";
import { MemoryScrubStore } from "../src/storage/d1.js";
import type { Env } from "../src/types.js";

const TEST_ENV: Env = {
  APP_NAME: "ScrubFix",
  APP_VERSION: "0.1.0",
  X402_NETWORK: "eip155:8453",
  X402_ASSET: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  X402_FACILITATOR_URL: "https://facilitator.test",
  PAY_TO_ADDRESS: "0x09E9519dC2b8492E5A272945e15d70199B8aF6B4",
  X402_ENABLED: "true",
};

test("Public discovery endpoints (/, /.well-known/agent.json, /.well-known/x402.json, /llms.txt, /health)", async () => {
  const store = new MemoryScrubStore();
  const home = await handleRequest(new Request("https://scrub.example/"), TEST_ENV, { store });
  assert.equal(home.status, 200);
  assert.match(await home.text(), /ScrubFix/);

  const card = (await (
    await handleRequest(new Request("https://scrub.example/.well-known/agent.json"), TEST_ENV, { store })
  ).json()) as { name: string; skills: unknown[] };
  assert.equal(card.name, "ScrubFix");
  assert.equal(card.skills.length, 3);

  const disc = (await (
    await handleRequest(new Request("https://scrub.example/.well-known/x402.json"), TEST_ENV, { store })
  ).json()) as { x402Version: number; endpoints: unknown[] };
  assert.equal(disc.x402Version, 2);
  assert.equal(disc.endpoints.length, 3);

  const llms = await handleRequest(new Request("https://scrub.example/llms.txt"), TEST_ENV, { store });
  assert.equal(llms.status, 200);
  assert.match(await llms.text(), /\/v1\/scrub\/pii/);

  const health = (await (
    await handleRequest(new Request("https://scrub.example/health"), TEST_ENV, { store })
  ).json()) as { ok: boolean; service: string };
  assert.equal(health.ok, true);
  assert.equal(health.service, "ScrubFix");
});

test("PII & secret redactor catches secrets, Luhn cards, SSN, email, phone, IPv4 without leaking raw secrets", async () => {
  const store = new MemoryScrubStore();
  const freeEnv: Env = { ...TEST_ENV, X402_ENABLED: "false" };
  const secretKey = "sk-proj-1234567890abcdefghijklmnop";
  const fakeSsn = "123-45-6789";
  const fakeCard = "4111 1111 1111 1111"; // Luhn valid test Visa
  const text = `Reach alice@example.com or (415) 555-0199 from 203.0.113.42. Key=${secretKey} Card=${fakeCard} SSN=${fakeSsn}`;

  const res = await handleRequest(
    new Request("https://scrub.example/v1/scrub/pii", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, mode: "placeholder" }),
    }),
    freeEnv,
    { store }
  );
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    redactedText: string;
    totalRedactions: number;
    categoriesFound: string[];
    riskLevel: string;
  };
  assert.equal(data.riskLevel, "critical");
  assert.ok(data.totalRedactions >= 6);
  assert.ok(!data.redactedText.includes(secretKey));
  assert.ok(!data.redactedText.includes(fakeSsn));
  assert.ok(!data.redactedText.includes("4111 1111 1111 1111"));
  assert.ok(!data.redactedText.includes("alice@example.com"));
  assert.ok(data.categoriesFound.includes("api_key"));
  assert.ok(data.categoriesFound.includes("credit_card"));
  assert.ok(data.categoriesFound.includes("ssn"));

  // Ensure demo cap (>2000 chars) returns 400
  const capRes = await handleRequest(
    new Request("https://scrub.example/demo/scrub", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "a".repeat(2001) }),
    }),
    TEST_ENV,
    { store }
  );
  assert.equal(capRes.status, 400);
});

test("JSON repair fixes markdown fences, comments, Python literals, unquoted keys, trailing commas, and balances brackets", async () => {
  const store = new MemoryScrubStore();
  const freeEnv: Env = { ...TEST_ENV, X402_ENABLED: "false" };
  const broken = [
    "Here is the output:",
    "```json",
    "{",
    "  // comment line",
    "  name: 'Alice',",
    "  active: True,",
    "  score: NaN,",
    "  items: [1, 2, 3,],",
    "  meta: { role: 'admin',",
    "```",
  ].join("\n");

  const res = await handleRequest(
    new Request("https://scrub.example/v1/repair/json", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        raw: broken,
        schema: {
          type: "object",
          required: ["name", "active", "items"],
          properties: {
            name: { type: "string" },
            active: { type: "boolean" },
            items: { type: "array" },
          },
        },
      }),
    }),
    freeEnv,
    { store }
  );
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    valid: boolean;
    schemaValid: boolean;
    parsed: { name: string; active: boolean; score: null; items: number[]; meta: { role: string } };
    repairsApplied: string[];
  };
  assert.equal(data.valid, true);
  assert.equal(data.schemaValid, true);
  assert.equal(data.parsed.name, "Alice");
  assert.equal(data.parsed.active, true);
  assert.equal(data.parsed.score, null);
  assert.deepEqual(data.parsed.items, [1, 2, 3]);
  assert.equal(data.parsed.meta.role, "admin");
  assert.ok(data.repairsApplied.length >= 4);
});

test("CSV normalizer handles BOM, semicolon delimiter, quoted newlines, duplicate headers, ragged rows, and type coercion", async () => {
  const store = new MemoryScrubStore();
  const freeEnv: Env = { ...TEST_ENV, X402_ENABLED: "false" };
  const messy = '\uFEFFid;name;name;note;active\n1;Alice;A;"line1\nline2";true\n\n2;Bob\n';

  const res = await handleRequest(
    new Request("https://scrub.example/v1/normalize/csv", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ csv: messy, coerceTypes: true }),
    }),
    freeEnv,
    { store }
  );
  assert.equal(res.status, 200);
  const data = (await res.json()) as {
    delimiter: string;
    headers: string[];
    rowCount: number;
    rows: Array<Record<string, unknown>>;
    issuesFixed: string[];
  };
  assert.equal(data.delimiter, ";");
  assert.deepEqual(data.headers, ["id", "name", "name_2", "note", "active"]);
  assert.equal(data.rowCount, 2);
  assert.equal(data.rows[0].id, 1);
  assert.equal(data.rows[0].active, true);
  assert.equal(data.rows[0].note, "line1\nline2");
  assert.equal(data.rows[1].active, null);
  assert.ok(data.issuesFixed.includes("stripped_utf8_bom"));
  assert.ok(data.issuesFixed.includes("deduplicated_or_named_headers"));
  assert.ok(data.issuesFixed.includes("padded_short_rows"));
});

test("Pure x402 v2 challenge (no maxAmountRequired), v1 verify fallback, and MCP server tools", async () => {
  const store = new MemoryScrubStore();

  // 1. Pure v2 402 on /v1/scrub/pii ($0.001 = 1000 micro-USDC)
  const c402 = await handleRequest(
    new Request("https://scrub.example/v1/scrub/pii", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello" }),
    }),
    TEST_ENV,
    { store }
  );
  assert.equal(c402.status, 402);
  assert.ok(c402.headers.get("payment-required"));
  const p402 = (await c402.json()) as {
    x402Version: number;
    accepts: Array<Record<string, unknown>>;
    alternativePayment: { type: string };
  };
  assert.equal(p402.x402Version, 2);
  assert.equal(p402.accepts[0].amount, "1000");
  assert.equal("maxAmountRequired" in p402.accepts[0], false);
  assert.equal(p402.alternativePayment.type, "prepaid_usdc_api_key");

  // 2. MCP tools/list returns 5 tools
  const listRes = await handleRequest(
    new Request("https://scrub.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
    TEST_ENV,
    { store }
  );
  const listJson = (await listRes.json()) as {
    result: {
      tools: Array<{
        name: string;
        title?: string;
        annotations?: Record<string, unknown>;
        inputSchema?: { properties?: Record<string, { description?: string }> };
      }>;
    };
  };
  assert.deepEqual(
    listJson.result.tools.map((t) => t.name),
    ["get_scrubfix_info", "claim_usdc_api_key", "redact_pii_secrets", "repair_json", "normalize_csv"]
  );
  for (const tool of listJson.result.tools) {
    assert.ok(tool.title && tool.title.length > 0, `Missing title on ${tool.name}`);
    assert.ok(tool.annotations, `Missing annotations on ${tool.name}`);
    for (const [p, d] of Object.entries(tool.inputSchema?.properties ?? {})) {
      assert.ok(d.description && d.description.length > 5, `Missing description on ${tool.name}.${p}`);
    }
  }
  const infoRes = await handleRequest(
    new Request("https://scrub.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "get_scrubfix_info", arguments: {} } }),
    }),
    TEST_ENV,
    { store }
  );
  assert.equal(infoRes.status, 200);
  const infoPayload = JSON.parse(((await infoRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text) as { brandPortal: string };
  assert.equal(infoPayload.brandPortal, "https://digitalfuture.cloud.run");
  const aliasRes = await handleRequest(
    new Request("https://scrub.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "scrubfix_info", arguments: {} } }),
    }),
    TEST_ENV,
    { store }
  );
  assert.equal(aliasRes.status, 200);
  assert.ok(((await aliasRes.json()) as { result: { content: Array<{ text: string }> } }).result.content[0].text.includes("ScrubFix"));

  // 3. MCP paid tool with v1 _meta["x402/payment"] sends pure v1 requirements
  let seenVerify: Record<string, unknown> | null = null;
  const mockFac: typeof fetch = async (input, init) => {
    const u = String(input);
    if (u.endsWith("/verify")) {
      seenVerify = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ isValid: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, transaction: "0xabc" }), { status: 200 });
  };
  const mcpPaid = await handleRequest(
    new Request("https://scrub.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "repair_json",
          arguments: { raw: "{a: 1,}" },
          _meta: { "x402/payment": { x402Version: 1, scheme: "exact", network: "base" } },
        },
      }),
    }),
    TEST_ENV,
    { store, fetchFn: mockFac }
  );
  assert.equal(mcpPaid.status, 200);
  const reqObj = seenVerify?.paymentRequirements as Record<string, unknown>;
  assert.equal(reqObj?.maxAmountRequired, "1000");
  assert.equal("amount" in reqObj, false);
});

test("Self-Serve Base USDC API key claim (sf_live_), anti-double-claim, and paid deduction", async () => {
  const store = new MemoryScrubStore();
  const txHash = "0x" + "cd".repeat(32);
  const payToTopic = "0x" + TEST_ENV.PAY_TO_ADDRESS!.slice(2).toLowerCase().padStart(64, "0");
  const payerTopic = "0x" + "2222222222222222222222222222222222222222".padStart(64, "0");
  const amountHex = "0x" + (200_000).toString(16).padStart(64, "0"); // $0.20

  const mockRpc: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          status: "0x1",
          logs: [
            {
              address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
              topics: [
                "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
                payerTopic,
                payToTopic,
              ],
              data: amountHex,
            },
          ],
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );

  const claimRes = await handleRequest(
    new Request("https://scrub.example/v1/keys/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txHash }),
    }),
    TEST_ENV,
    { store, fetchFn: mockRpc }
  );
  assert.equal(claimRes.status, 200);
  const claimed = (await claimRes.json()) as { apiKey: string; balanceMicroUsdc: number };
  assert.ok(claimed.apiKey.startsWith("sf_live_"));
  assert.equal(claimed.balanceMicroUsdc, 200_000);

  const dupRes = await handleRequest(
    new Request("https://scrub.example/v1/keys/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txHash }),
    }),
    TEST_ENV,
    { store, fetchFn: mockRpc }
  );
  assert.equal(dupRes.status, 409);

  const paidRes = await handleRequest(
    new Request("https://scrub.example/v1/normalize/csv", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": claimed.apiKey },
      body: JSON.stringify({ csv: "a,b\n1,2" }),
    }),
    TEST_ENV,
    { store }
  );
  assert.equal(paidRes.status, 200);
  assert.equal(paidRes.headers.get("x-scrubfix-balance-microusdc"), "198000");
});
