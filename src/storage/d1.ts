import type { D1DatabaseLike } from "../types.js";

export interface ApiKeyRecord {
  keyHash: string;
  keyPrefix: string;
  balanceMicroUsdc: number;
  totalDepositedMicroUsdc: number;
  totalSpentMicroUsdc: number;
  callsCount: number;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface UsdcClaimRecord {
  txHash: string;
  keyHash: string;
  payerAddress: string;
  amountMicroUsdc: number;
  claimedAt: string;
}

export interface ScrubStore {
  getApiKey(keyHash: string): Promise<ApiKeyRecord | null>;
  getUsdcClaim(txHash: string): Promise<UsdcClaimRecord | null>;
  creditApiKeyFromClaim(
    claim: UsdcClaimRecord,
    keyPrefix: string
  ): Promise<{ credited: boolean; key: ApiKeyRecord | null }>;
  debitApiKey(
    keyHash: string,
    amountMicroUsdc: number
  ): Promise<{ ok: boolean; balanceMicroUsdc: number }>;
  recordMetric(
    route: string,
    kind: "paid" | "free" | "challenge_402" | "error",
    revenueMicroUsdc?: number
  ): Promise<void>;
  getMetricsSummary(): Promise<Array<Record<string, unknown>>>;
}

export class MemoryScrubStore implements ScrubStore {
  private apiKeys = new Map<string, ApiKeyRecord>();
  private usdcClaims = new Map<string, UsdcClaimRecord>();
  private metrics = new Map<
    string,
    {
      day: string;
      route: string;
      paid_calls: number;
      free_calls: number;
      challenges_402: number;
      errors: number;
      revenue_micro_usdc: number;
    }
  >();

  async getApiKey(keyHash: string): Promise<ApiKeyRecord | null> {
    return this.apiKeys.get(keyHash) ?? null;
  }

  async getUsdcClaim(txHash: string): Promise<UsdcClaimRecord | null> {
    return this.usdcClaims.get(txHash.toLowerCase()) ?? null;
  }

  async creditApiKeyFromClaim(
    claim: UsdcClaimRecord,
    keyPrefix: string
  ): Promise<{ credited: boolean; key: ApiKeyRecord | null }> {
    const normalizedTx = claim.txHash.toLowerCase();
    if (this.usdcClaims.has(normalizedTx)) {
      return { credited: false, key: this.apiKeys.get(claim.keyHash) ?? null };
    }
    this.usdcClaims.set(normalizedTx, { ...claim, txHash: normalizedTx });
    const existing = this.apiKeys.get(claim.keyHash);
    const updated: ApiKeyRecord = existing
      ? {
          ...existing,
          balanceMicroUsdc: existing.balanceMicroUsdc + claim.amountMicroUsdc,
          totalDepositedMicroUsdc: existing.totalDepositedMicroUsdc + claim.amountMicroUsdc,
        }
      : {
          keyHash: claim.keyHash,
          keyPrefix,
          balanceMicroUsdc: claim.amountMicroUsdc,
          totalDepositedMicroUsdc: claim.amountMicroUsdc,
          totalSpentMicroUsdc: 0,
          callsCount: 0,
          createdAt: claim.claimedAt,
          lastUsedAt: null,
        };
    this.apiKeys.set(claim.keyHash, updated);
    return { credited: true, key: updated };
  }

  async debitApiKey(
    keyHash: string,
    amountMicroUsdc: number
  ): Promise<{ ok: boolean; balanceMicroUsdc: number }> {
    const existing = this.apiKeys.get(keyHash);
    if (!existing || existing.balanceMicroUsdc < amountMicroUsdc) {
      return { ok: false, balanceMicroUsdc: existing?.balanceMicroUsdc ?? 0 };
    }
    existing.balanceMicroUsdc -= amountMicroUsdc;
    existing.totalSpentMicroUsdc += amountMicroUsdc;
    existing.callsCount += 1;
    existing.lastUsedAt = new Date().toISOString();
    return { ok: true, balanceMicroUsdc: existing.balanceMicroUsdc };
  }

  async recordMetric(
    route: string,
    kind: "paid" | "free" | "challenge_402" | "error",
    revenueMicroUsdc = 0
  ) {
    const day = new Date().toISOString().slice(0, 10);
    const key = `${day}|${route}`;
    const m = this.metrics.get(key) ?? {
      day,
      route,
      paid_calls: 0,
      free_calls: 0,
      challenges_402: 0,
      errors: 0,
      revenue_micro_usdc: 0,
    };
    if (kind === "paid") m.paid_calls += 1;
    if (kind === "free") m.free_calls += 1;
    if (kind === "challenge_402") m.challenges_402 += 1;
    if (kind === "error") m.errors += 1;
    m.revenue_micro_usdc += revenueMicroUsdc;
    this.metrics.set(key, m);
  }

  async getMetricsSummary() {
    return Array.from(this.metrics.values());
  }
}

export class D1ScrubStore implements ScrubStore {
  constructor(private readonly db: D1DatabaseLike) {}

  async getApiKey(keyHash: string): Promise<ApiKeyRecord | null> {
    const row = await this.db
      .prepare(
        "SELECT key_hash, key_prefix, balance_micro_usdc, total_deposited_micro_usdc, total_spent_micro_usdc, calls_count, created_at, last_used_at FROM api_keys WHERE key_hash = ?"
      )
      .bind(keyHash)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      keyHash: String(row.key_hash),
      keyPrefix: String(row.key_prefix),
      balanceMicroUsdc: Number(row.balance_micro_usdc ?? 0),
      totalDepositedMicroUsdc: Number(row.total_deposited_micro_usdc ?? 0),
      totalSpentMicroUsdc: Number(row.total_spent_micro_usdc ?? 0),
      callsCount: Number(row.calls_count ?? 0),
      createdAt: String(row.created_at),
      lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    };
  }

  async getUsdcClaim(txHash: string): Promise<UsdcClaimRecord | null> {
    const row = await this.db
      .prepare(
        "SELECT tx_hash, key_hash, payer_address, amount_micro_usdc, claimed_at FROM usdc_claims WHERE tx_hash = ?"
      )
      .bind(txHash.toLowerCase())
      .first<Record<string, unknown>>();
    if (!row) return null;
    return {
      txHash: String(row.tx_hash),
      keyHash: String(row.key_hash),
      payerAddress: String(row.payer_address),
      amountMicroUsdc: Number(row.amount_micro_usdc ?? 0),
      claimedAt: String(row.claimed_at),
    };
  }

  async creditApiKeyFromClaim(
    claim: UsdcClaimRecord,
    keyPrefix: string
  ): Promise<{ credited: boolean; key: ApiKeyRecord | null }> {
    const normalizedTx = claim.txHash.toLowerCase();
    const ins = await this.db
      .prepare(
        `INSERT OR IGNORE INTO usdc_claims (tx_hash, key_hash, payer_address, amount_micro_usdc, claimed_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(normalizedTx, claim.keyHash, claim.payerAddress, claim.amountMicroUsdc, claim.claimedAt)
      .run();
    if (!ins.success || (ins.meta && Number(ins.meta.changes ?? 0) === 0)) {
      return { credited: false, key: await this.getApiKey(claim.keyHash) };
    }
    await this.db
      .prepare(
        `INSERT INTO api_keys (key_hash, key_prefix, balance_micro_usdc, total_deposited_micro_usdc, total_spent_micro_usdc, calls_count, created_at, last_used_at)
         VALUES (?, ?, ?, ?, 0, 0, ?, NULL)
         ON CONFLICT(key_hash) DO UPDATE SET
           balance_micro_usdc = api_keys.balance_micro_usdc + excluded.balance_micro_usdc,
           total_deposited_micro_usdc = api_keys.total_deposited_micro_usdc + excluded.total_deposited_micro_usdc`
      )
      .bind(claim.keyHash, keyPrefix, claim.amountMicroUsdc, claim.amountMicroUsdc, claim.claimedAt)
      .run();
    return { credited: true, key: await this.getApiKey(claim.keyHash) };
  }

  async debitApiKey(
    keyHash: string,
    amountMicroUsdc: number
  ): Promise<{ ok: boolean; balanceMicroUsdc: number }> {
    const now = new Date().toISOString();
    const res = await this.db
      .prepare(
        `UPDATE api_keys
         SET balance_micro_usdc = balance_micro_usdc - ?,
             total_spent_micro_usdc = total_spent_micro_usdc + ?,
             calls_count = calls_count + 1,
             last_used_at = ?
         WHERE key_hash = ? AND balance_micro_usdc >= ?`
      )
      .bind(amountMicroUsdc, amountMicroUsdc, now, keyHash, amountMicroUsdc)
      .run();
    const current = await this.getApiKey(keyHash);
    const ok = Boolean(res.success && (!res.meta || Number(res.meta.changes ?? 0) > 0));
    return { ok, balanceMicroUsdc: current?.balanceMicroUsdc ?? 0 };
  }

  async recordMetric(
    route: string,
    kind: "paid" | "free" | "challenge_402" | "error",
    revenueMicroUsdc = 0
  ) {
    const day = new Date().toISOString().slice(0, 10);
    await this.db
      .prepare(
        `INSERT INTO request_metrics (day, route, paid_calls, free_calls, challenges_402, errors, revenue_micro_usdc)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, route) DO UPDATE SET
           paid_calls = request_metrics.paid_calls + excluded.paid_calls,
           free_calls = request_metrics.free_calls + excluded.free_calls,
           challenges_402 = request_metrics.challenges_402 + excluded.challenges_402,
           errors = request_metrics.errors + excluded.errors,
           revenue_micro_usdc = request_metrics.revenue_micro_usdc + excluded.revenue_micro_usdc`
      )
      .bind(
        day,
        route,
        kind === "paid" ? 1 : 0,
        kind === "free" ? 1 : 0,
        kind === "challenge_402" ? 1 : 0,
        kind === "error" ? 1 : 0,
        revenueMicroUsdc
      )
      .run();
  }

  async getMetricsSummary() {
    const res = await this.db
      .prepare("SELECT * FROM request_metrics ORDER BY day DESC, route ASC LIMIT 60")
      .all<Record<string, unknown>>();
    return res.results;
  }
}

const fallback = new MemoryScrubStore();
export function getStore(db?: D1DatabaseLike): ScrubStore {
  return db ? new D1ScrubStore(db) : fallback;
}
