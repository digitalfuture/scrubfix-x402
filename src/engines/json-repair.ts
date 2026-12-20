import type { JsonRepairInput } from "../types.js";

export interface SchemaIssue {
  path: string;
  message: string;
}

export interface JsonRepairResult {
  valid: boolean;
  repairedJson: string;
  parsed: unknown;
  repairsApplied: string[];
  schemaValid: boolean | null;
  schemaIssues: SchemaIssue[];
}

function stripMarkdownFences(raw: string, fixes: string[]): string {
  const fenceMatch = raw.match(/```(?:json|jsonc|js|javascript|python)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    fixes.push("stripped_markdown_fence");
    return fenceMatch[1].trim();
  }
  return raw;
}

function extractJsonSlice(raw: string, fixes: string[]): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return trimmed;
  const firstObj = trimmed.indexOf("{");
  const firstArr = trimmed.indexOf("[");
  let start = -1;
  if (firstObj !== -1 && firstArr !== -1) start = Math.min(firstObj, firstArr);
  else start = Math.max(firstObj, firstArr);
  if (start > 0) {
    fixes.push("trimmed_leading_prose");
    return trimmed.slice(start);
  }
  return trimmed;
}

function stripCommentsAndFixStrings(input: string, fixes: string[]): string {
  let out = "";
  let i = 0;
  let inString = false;
  let quoteChar = '"';
  let convertedSingle = false;
  let strippedComments = false;
  let escapedNewlines = false;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      if (ch === "\\" && i + 1 < input.length) {
        if (quoteChar === "'" && next === "'") {
          out += "'";
          i += 2;
          continue;
        }
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === quoteChar) {
        out += '"';
        inString = false;
        i += 1;
        continue;
      }
      if (quoteChar === "'" && ch === '"') {
        out += '\\"';
        i += 1;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        escapedNewlines = true;
        i += 1;
        continue;
      }
      if (ch === "\r") {
        escapedNewlines = true;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    // Outside string
    if (ch === "/" && next === "/") {
      strippedComments = true;
      while (i < input.length && input[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      strippedComments = true;
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quoteChar = ch;
      if (ch === "'") convertedSingle = true;
      out += '"';
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  if (inString) {
    out += '"';
    fixes.push("closed_unterminated_string");
  }
  if (convertedSingle) fixes.push("converted_single_quotes");
  if (strippedComments) fixes.push("stripped_comments");
  if (escapedNewlines) fixes.push("escaped_raw_newlines");
  return out;
}

function replaceOutsideStrings(
  input: string,
  replacer: (segment: string) => string
): string {
  let out = "";
  let i = 0;
  let chunkStart = 0;
  let inString = false;

  while (i < input.length) {
    const ch = input[i];
    if (inString) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += input.slice(chunkStart, i + 1);
        chunkStart = i + 1;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      out += replacer(input.slice(chunkStart, i));
      chunkStart = i;
      inString = true;
    }
    i += 1;
  }
  if (chunkStart < input.length) {
    out += inString ? input.slice(chunkStart) : replacer(input.slice(chunkStart));
  }
  return out;
}

function balanceDelimiters(input: string, fixes: string[]): string {
  const stack: string[] = [];
  let out = "";
  let inString = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (ch === "\\" && i + 1 < input.length) {
        out += input[i + 1];
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "{") {
      stack.push("}");
      out += ch;
    } else if (ch === "[") {
      stack.push("]");
      out += ch;
    } else if (ch === "}" || ch === "]") {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        out += ch;
      } else {
        fixes.push("dropped_extra_closing_delimiter");
      }
      if (stack.length === 0) {
        const rest = input.slice(i + 1).trim();
        if (rest.length > 0) {
          fixes.push("trimmed_trailing_prose");
        }
        break;
      }
    } else {
      out += ch;
    }
  }

  if (stack.length > 0) {
    out = out.replace(/,\s*$/, "");
    out += stack.reverse().join("");
    fixes.push("closed_unbalanced_delimiters");
  }
  return out;
}

function validateSimpleSchema(
  value: unknown,
  schema: Record<string, unknown>,
  path: string,
  issues: SchemaIssue[]
): void {
  const expectedType = schema.type;
  if (typeof expectedType === "string") {
    const actualType =
      value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    if (expectedType === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        issues.push({ path, message: `Expected integer, got ${actualType}` });
        return;
      }
    } else if (actualType !== expectedType) {
      issues.push({ path, message: `Expected ${expectedType}, got ${actualType}` });
      return;
    }
  }

  if (Array.isArray(schema.required) && value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const req of schema.required) {
      const k = String(req);
      if (!(k in obj)) {
        issues.push({ path: `${path}.${k}`, message: "Missing required property" });
      }
    }
  }

  if (schema.properties && value && typeof value === "object" && !Array.isArray(value)) {
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const obj = value as Record<string, unknown>;
    for (const [k, propSchema] of Object.entries(props)) {
      if (k in obj && propSchema && typeof propSchema === "object") {
        validateSimpleSchema(obj[k], propSchema, `${path}.${k}`, issues);
      }
    }
  }

  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    const itemSchema = schema.items as Record<string, unknown>;
    value.forEach((item, idx) => {
      validateSimpleSchema(item, itemSchema, `${path}[${idx}]`, issues);
    });
  }
}

export function repairJson(input: JsonRepairInput): JsonRepairResult {
  if (typeof input.raw !== "string") {
    throw new Error("Field 'raw' must be a string");
  }

  const fixes: string[] = [];
  let parsed: unknown;

  // Fast path: already valid JSON
  try {
    parsed = JSON.parse(input.raw);
    const schemaIssues: SchemaIssue[] = [];
    let schemaValid: boolean | null = null;
    if (input.schema && typeof input.schema === "object") {
      validateSimpleSchema(parsed, input.schema, "$", schemaIssues);
      schemaValid = schemaIssues.length === 0;
    }
    return {
      valid: true,
      repairedJson: JSON.stringify(parsed, null, 2),
      parsed,
      repairsApplied: [],
      schemaValid,
      schemaIssues,
    };
  } catch {
    // proceed to deterministic repairs
  }

  let s = stripMarkdownFences(input.raw, fixes);
  s = extractJsonSlice(s, fixes);
  s = stripCommentsAndFixStrings(s, fixes);

  let replacedLiterals = false;
  let quotedKeys = false;
  s = replaceOutsideStrings(s, (seg) => {
    let cur = seg;
    const afterPy = cur
      .replace(/\bTrue\b/g, "true")
      .replace(/\bFalse\b/g, "false")
      .replace(/\bNone\b/g, "null")
      .replace(/\b-?Infinity\b/g, "null")
      .replace(/\bNaN\b/g, "null");
    if (afterPy !== cur) {
      replacedLiterals = true;
      cur = afterPy;
    }
    const afterKeys = cur.replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$-]*)(\s*:)/g, '$1"$2"$3');
    if (afterKeys !== cur) {
      quotedKeys = true;
      cur = afterKeys;
    }
    return cur;
  });
  if (replacedLiterals) fixes.push("normalized_python_or_nonfinite_literals");
  if (quotedKeys) fixes.push("quoted_unquoted_keys");

  // Remove trailing commas outside strings
  const beforeTrailing = s;
  s = replaceOutsideStrings(s, (seg) => seg.replace(/,(\s*[}\]])/g, "$1"));
  if (s !== beforeTrailing) fixes.push("removed_trailing_commas");

  s = balanceDelimiters(s, fixes);

  // Final trailing comma sweep after balancing
  const beforeTrailing2 = s;
  s = replaceOutsideStrings(s, (seg) => seg.replace(/,(\s*[}\]])/g, "$1"));
  if (s !== beforeTrailing2 && !fixes.includes("removed_trailing_commas")) {
    fixes.push("removed_trailing_commas");
  }

  try {
    parsed = JSON.parse(s);
  } catch (err) {
    return {
      valid: false,
      repairedJson: s,
      parsed: null,
      repairsApplied: fixes,
      schemaValid: input.schema ? false : null,
      schemaIssues: [
        { path: "$", message: err instanceof Error ? err.message : "Could not parse repaired JSON" },
      ],
    };
  }

  const schemaIssues: SchemaIssue[] = [];
  let schemaValid: boolean | null = null;
  if (input.schema && typeof input.schema === "object") {
    validateSimpleSchema(parsed, input.schema, "$", schemaIssues);
    schemaValid = schemaIssues.length === 0;
  }

  return {
    valid: true,
    repairedJson: JSON.stringify(parsed, null, 2),
    parsed,
    repairsApplied: fixes,
    schemaValid,
    schemaIssues,
  };
}
