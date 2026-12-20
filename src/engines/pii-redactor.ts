import type { PiiRedactInput, RedactMode } from "../types.js";

export interface RedactionFinding {
  category: string;
  count: number;
  severity: "low" | "medium" | "high" | "critical";
}

export interface PiiRedactResult {
  redactedText: string;
  mode: RedactMode;
  totalRedactions: number;
  categoriesFound: string[];
  findings: RedactionFinding[];
  riskLevel: "none" | "low" | "medium" | "high" | "critical";
}

const DEFAULT_CATEGORIES = [
  "private_key",
  "api_key",
  "jwt",
  "credit_card",
  "ssn",
  "iban",
  "email",
  "phone",
  "ipv4",
  "hex_secret",
];

function luhnCheck(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function stableShortHash(input: string): string {
  // Deterministic non-reversible FNV-1a 64-bit-like hex fingerprint (synchronous, zero secret leakage)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0").slice(0, 4);
}

function maskValue(value: string, category: string): string {
  if (category === "email") {
    const at = value.indexOf("@");
    if (at <= 0) return "[EMAIL]";
    const user = value.slice(0, at);
    const domain = value.slice(at + 1);
    return `${user[0]}***@${domain}`;
  }
  if (category === "credit_card") {
    const digits = value.replace(/\D/g, "");
    return `****-****-****-${digits.slice(-4)}`;
  }
  if (category === "ssn") {
    return `***-**-${value.slice(-4)}`;
  }
  if (category === "phone") {
    const digits = value.replace(/\D/g, "");
    return `***-***-${digits.slice(-4)}`;
  }
  if (category === "private_key") {
    return "-----BEGIN [REDACTED PRIVATE KEY]-----";
  }
  if (category === "api_key" || category === "jwt" || category === "hex_secret") {
    if (value.length <= 8) return "****";
    return `${value.slice(0, 3)}***${value.slice(-3)}`;
  }
  if (category === "iban") {
    return `${value.slice(0, 4)}****${value.slice(-4)}`;
  }
  if (category === "ipv4") {
    const parts = value.split(".");
    return parts.length === 4 ? `${parts[0]}.${parts[1]}.*.*` : "*.*.*.*";
  }
  return "[REDACTED]";
}

function formatReplacement(value: string, category: string, mode: RedactMode): string {
  if (mode === "mask") return maskValue(value, category);
  if (mode === "hash") return `[${category.toUpperCase()}_${stableShortHash(value)}]`;
  return `[REDACTED_${category.toUpperCase()}]`;
}

interface Rule {
  category: string;
  severity: "low" | "medium" | "high" | "critical";
  regex: RegExp;
  validate?: (match: string) => boolean;
}

const RULES: Rule[] = [
  {
    category: "private_key",
    severity: "critical",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    category: "api_key",
    severity: "critical",
    regex: /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/g,
  },
  {
    category: "jwt",
    severity: "high",
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    category: "hex_secret",
    severity: "critical",
    regex: /((?:secret|token|apikey|api_key|private_key|privkey|auth|bearer|password)\s*[:=]\s*["']?)(?:0x)?[0-9a-fA-F]{32,128}\b/gi,
  },
  {
    category: "credit_card",
    severity: "high",
    regex: /\b(?:\d[ -]?){13,18}\d\b/g,
    validate: luhnCheck,
  },
  {
    category: "ssn",
    severity: "high",
    regex: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g,
  },
  {
    category: "iban",
    severity: "medium",
    regex: /\b[A-Z]{2}\d{2}[ ]?(?:[A-Z0-9]{4}[ ]?){3,7}[A-Z0-9]{1,4}\b/g,
    validate: (m) => m.replace(/\s+/g, "").length >= 15 && m.replace(/\s+/g, "").length <= 34,
  },
  {
    category: "email",
    severity: "medium",
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    category: "phone",
    severity: "medium",
    regex: /(?<!\w)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}\b/g,
    validate: (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 10 && digits.length <= 15;
    },
  },
  {
    category: "ipv4",
    severity: "low",
    regex: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
    validate: (m) => m !== "127.0.0.1" && m !== "0.0.0.0",
  },
];

const SEVERITY_RANK: Record<string, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export function redactPiiAndSecrets(input: PiiRedactInput): PiiRedactResult {
  if (typeof input.text !== "string") {
    throw new Error("Field 'text' must be a string");
  }
  const mode: RedactMode =
    input.mode === "mask" || input.mode === "hash" || input.mode === "placeholder"
      ? input.mode
      : "placeholder";
  const enabled = new Set(
    Array.isArray(input.categories) && input.categories.length > 0
      ? input.categories.map((c) => String(c).toLowerCase().trim())
      : DEFAULT_CATEGORIES
  );

  let text = input.text;
  const counts = new Map<string, { count: number; severity: RedactionFinding["severity"] }>();
  let totalRedactions = 0;

  for (const rule of RULES) {
    if (!enabled.has(rule.category)) continue;

    if (rule.category === "hex_secret") {
      text = text.replace(rule.regex, (full, prefix: string) => {
        const secretPart = full.slice(prefix.length);
        const rep = formatReplacement(secretPart, rule.category, mode);
        const prev = counts.get(rule.category);
        counts.set(rule.category, { count: (prev?.count ?? 0) + 1, severity: rule.severity });
        totalRedactions += 1;
        return `${prefix}${rep}`;
      });
      continue;
    }

    text = text.replace(rule.regex, (match) => {
      // Avoid double-redacting already replaced placeholders
      if (match.startsWith("[REDACTED_") || match.includes("***")) return match;
      if (rule.validate && !rule.validate(match)) return match;
      const prev = counts.get(rule.category);
      counts.set(rule.category, { count: (prev?.count ?? 0) + 1, severity: rule.severity });
      totalRedactions += 1;
      return formatReplacement(match, rule.category, mode);
    });
  }

  const findings: RedactionFinding[] = Array.from(counts.entries()).map(([category, info]) => ({
    category,
    count: info.count,
    severity: info.severity,
  }));

  let riskLevel: PiiRedactResult["riskLevel"] = "none";
  for (const f of findings) {
    if (SEVERITY_RANK[f.severity] > SEVERITY_RANK[riskLevel]) {
      riskLevel = f.severity;
    }
  }

  return {
    redactedText: text,
    mode,
    totalRedactions,
    categoriesFound: findings.map((f) => f.category),
    findings,
    riskLevel,
  };
}
