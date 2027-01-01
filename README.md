# ScrubFix — Deterministic PII Redactor, JSON Repair & CSV Normalizer (`x402` + Remote MCP)

[![ScrubFix — Serverdex Report Card](https://serverdex.io/server/io-github-digitalfuture-scrubfix-x402/report-badge.svg)](https://serverdex.io/server/io-github-digitalfuture-scrubfix-x402?utm_source=report-badge)
[![ScrubFix MCP on mcprush](https://mcprush.com/badge/scrubfix-pii-redactor-json-repair-csv-normali-mcp/card.svg)](https://mcprush.com/to/scrubfix-pii-redactor-json-repair-csv-normali-mcp?ref=badge)

<!-- QUICK_PAY_START -->
## Quick Payment Options (Card or Crypto)

- **💳 Card / Apple Pay (No crypto wallet required):** Buy a prepaid credit pack (**$5 / $10 / $20**, never expires) via [**Polar.sh Checkout**](https://buy.polar.sh/polar_cl_FJa66QZyMpP1QpVxGxYcrYiz4Qd4GBmGywNSV1uySi6) and pass `X-API-Key: DF_LIVE_-...` across **all 11 DigitalFuture REST API & Remote MCP services**.
- **⚡ Dual-Rail `x402` USDC (Pay-Per-Call, Zero API Key):**
  - **Base Mainnet (`eip155:8453`):** `0x09E9519dC2b8492E5A272945e15d70199B8aF6B4`
  - **Solana Mainnet (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`):** `5Krb4iAfhSUapx3Bq6P21WDRLGgCkpGPfHMexaM1kqKy`
- **Apify Store (`$0.01`/op):** https://apify.com/digitalfuture/scrubfix-pii-json-csv
- **Agensi Skill (`Free`):** https://www.agensi.io/skills/pii-redactor-json-repair-and-csv-normalizer
- **🚀 30-Second Quickstart (Claude Code, Cursor, LangGraph, OpenAI Agents):** https://github.com/digitalfuture/mcp-x402-quickstart
- **Agents Index (Verified + Partner):** [io.github.digitalfuture/scrubfix-x402](https://agentsindex.org/agents/io-github-digitalfuture-scrubfix-x402/)
<!-- QUICK_PAY_END -->

Live endpoint: **https://scrubfix.pulauberapi.workers.dev**  
Remote MCP (Streamable HTTP): **https://scrubfix.pulauberapi.workers.dev/mcp**  
Official MCP Registry: `io.github.digitalfuture/scrubfix-x402`

100% deterministic edge data-hygiene API for AI agents — **zero LLM calls, zero external APIs, zero data retention**:
- **PII & Secret Redactor (`POST /v1/scrub/pii`)**: Redacts API keys (`sk-`, `ghp_`, `github_pat_`, `AKIA`, `AIza`), PEM private keys, JWTs, hex secrets, Luhn-verified credit cards, SSNs, IBANs, emails, phones, and IPv4s in `mask`, `placeholder`, or `hash` mode.
- **Broken JSON Repair (`POST /v1/repair/json`)**: Strips markdown fences/prose & comments, converts Python `True`/`False`/`None` & `NaN`/`Infinity`, fixes single quotes, unquoted keys, trailing commas, raw newlines & unbalanced brackets, with optional schema validation.
- **RFC-4180 CSV Normalizer (`POST /v1/normalize/csv`)**: Auto-detects delimiters (`,`, `;`, `\t`, `|`), handles quoted newlines & UTF-8 BOM, deduplicates headers, pads/trims ragged rows, optionally coerces types.

## Pricing (Base Mainnet USDC — `eip155:8453`)
Pay per call via **x402 v1/v2** OR **Self-Serve Prepaid Base USDC API Keys** (send `>= $0.10 USDC` on Base → `POST /v1/keys/claim` or MCP tool `claim_usdc_api_key` → pass `X-API-Key: sf_live_...`):

| Endpoint | MCP Tool | Price (USDC) | Purpose |
| :--- | :--- | :---: | :--- |
| `POST /v1/scrub/pii` | `redact_pii_secrets` | `$0.001` | Deterministic PII & secret redaction |
| `POST /v1/repair/json` | `repair_json` | `$0.001` | Repair broken LLM/tool JSON + optional schema check |
| `POST /v1/normalize/csv` | `normalize_csv` | `$0.002` | RFC-4180 CSV/TSV normalization + JSON rows |
| `POST /demo/scrub` | `scrubfix_info` / `claim_usdc_api_key` | Free | Live preview (max 2,000 chars) & USDC key claiming |

## Discovery
- `/.well-known/x402.json`
- `/.well-known/agent.json`
- `/llms.txt`
- `/health`

## License
MIT
