import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const sharedEnvPath = path.resolve(rootDir, "..", "agentguard", ".env.local");

function loadEnvFile(filePath) {
  const env = {};
  if (!fs.existsSync(filePath)) return env;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return env;
}

const fileEnv = loadEnvFile(sharedEnvPath);
const token = process.env.CLOUDFLARE_API_TOKEN || fileEnv.CLOUDFLARE_API_TOKEN;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || fileEnv.CLOUDFLARE_ACCOUNT_ID;
const scriptName = "scrubfix";
const dbName = "scrubfix-db";

if (!token || !accountId) {
  console.error("Missing CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID");
  process.exit(1);
}

const API = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
const authHeaders = { Authorization: `Bearer ${token}` };

async function cfJson(urlPath, init = {}) {
  const res = await fetch(`${API}${urlPath}`, {
    ...init,
    headers: { ...authHeaders, ...(init.headers || {}) },
  });
  const text = await res.text();
  const data = JSON.parse(text);
  if (!res.ok || data.success === false) {
    throw new Error(`Cloudflare API error (${res.status}) ${urlPath}: ${JSON.stringify(data.errors || data)}`);
  }
  return data.result;
}

async function waitForHealth(publicUrl) {
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    try {
      const res = await fetch(`${publicUrl}/health`);
      if (res.status === 200) return res;
    } catch {
      // retry while workers.dev propagates
    }
  }
  return fetch(`${publicUrl}/health`);
}

async function main() {
  const list = await cfJson(`/d1/database?name=${encodeURIComponent(dbName)}`);
  let db = Array.isArray(list) ? list.find((d) => d.name === dbName) : null;
  if (!db) {
    console.log(`Creating D1 database '${dbName}'...`);
    db = await cfJson("/d1/database", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: dbName }),
    });
  } else {
    console.log(`Found existing D1 database '${dbName}' (${db.uuid})`);
  }

  const migDir = path.join(rootDir, "migrations");
  const migFiles = fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of migFiles) {
    const sql = fs
      .readFileSync(path.join(migDir, file), "utf8")
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n");
    for (const stmt of sql.split(/;\s*(?:\r?\n|$)/).map((s) => s.trim()).filter(Boolean)) {
      await cfJson(`/d1/database/${db.uuid}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql: stmt }),
      });
    }
  }

  const sub = await cfJson("/workers/subdomain");
  const workerCode = fs.readFileSync(path.join(rootDir, "dist", "worker.js"), "utf8");
  const billingList = await cfJson("/d1/database?name=agentguard-db");
  const billingDb = Array.isArray(billingList) ? billingList.find((d) => d.name === "agentguard-db") : null;
  if (!billingDb || !billingDb.uuid) {
    throw new Error("Shared BILLING_DB 'agentguard-db' not found in Cloudflare account.");
  }
  const billingDbId = billingDb.uuid;
  const metadata = {
    main_module: "worker.js",
    compatibility_date: "2026-01-15",
    bindings: [
      ...((fileEnv.CDP_API_KEY_ID || fileEnv.COINBASE_API_KEY) && (fileEnv.CDP_API_KEY_SECRET || fileEnv.COINBASE_API_SECRET)
        ? [
            { type: "secret_text", name: "CDP_API_KEY_ID", text: fileEnv.CDP_API_KEY_ID || fileEnv.COINBASE_API_KEY },
            { type: "secret_text", name: "CDP_API_KEY_SECRET", text: fileEnv.CDP_API_KEY_SECRET || fileEnv.COINBASE_API_SECRET },
          ]
        : []),
      { type: "d1", name: "DB", id: db.uuid },
      { type: "d1", name: "BILLING_DB", id: billingDbId },
      { type: "plain_text", name: "APP_NAME", text: "ScrubFix" },
      { type: "plain_text", name: "APP_VERSION", text: "0.1.1" },
      { type: "plain_text", name: "X402_NETWORK", text: fileEnv.X402_NETWORK || "eip155:8453" },
      {
        type: "plain_text",
        name: "X402_ASSET",
        text: fileEnv.X402_ASSET || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      },
      {
        type: "plain_text",
        name: "X402_FACILITATOR_URL",
        text: fileEnv.X402_FACILITATOR_URL || "https://facilitator.payai.network",
      },
      { type: "plain_text", name: "PAY_TO_ADDRESS", text: fileEnv.PAY_TO_ADDRESS },
      { type: "plain_text", name: "X402_ENABLED", text: "true" },
    ],
  };

  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append("worker.js", new Blob([workerCode], { type: "application/javascript+module" }), "worker.js");

  await cfJson(`/workers/scripts/${scriptName}`, { method: "PUT", body: form });
  await cfJson(`/workers/scripts/${scriptName}/subdomain`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });

  const publicUrl = `https://${scriptName}.${sub.subdomain}.workers.dev`;
  console.log(`DEPLOY_SUCCESS_URL=${publicUrl}`);

  const health = await waitForHealth(publicUrl);
  console.log(`LIVE_HEALTH_STATUS=${health.status}`, await health.text());

  const demo = await fetch(`${publicUrl}/demo/scrub`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Email alice@example.com key=sk-proj-1234567890abcdefghijklmnop" }),
  });
  const dj = await demo.json();
  console.log(
    `LIVE_DEMO_SCRUB=${demo.status} TOTAL=${dj.totalRedactions} RISK=${dj.riskLevel}`
  );

  const p402 = await fetch(`${publicUrl}/v1/scrub/pii`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "test" }),
  });
  const pj = await p402.json();
  const opt = pj.accepts?.[0];
  console.log(
    `LIVE_402=${p402.status} VER=${pj.x402Version} PAY_TO=${opt?.payTo} AMT=${opt?.amount} HAS_LEGACY=${"maxAmountRequired" in (opt || {})}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
