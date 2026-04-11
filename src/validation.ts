import type { PriorExchange } from "./prompt-builder.js";

/**
 * Per-field size limits for prior_exchange. Prevents multi-round accumulation
 * attacks where a single field balloons while others stay small.
 * Exported so tests can reference the exact thresholds (avoids magic numbers).
 * `as const` gives readonly semantics in the type system.
 */
export const VALIDATION_LIMITS = {
  claudePosition: 5000,
  claudeResponse: 3000,
  objectionItem: 500,
  objections: 10,
  disagreementItem: 500,
  disagreements: 10,
} as const;

/**
 * Recursively walk an object/array and return paths of any arrays
 * whose length exceeds the given limit. Catches nested arrays like
 * judge.options[].pros that would bypass a top-level-only check.
 */
export function findOversizedArrays(value: unknown, limit: number, path = ""): string[] {
  const oversized: string[] = [];

  if (Array.isArray(value)) {
    if (value.length > limit) {
      oversized.push(`${path || "array"} (${value.length} items)`);
    }
    value.forEach((item, i) => {
      oversized.push(...findOversizedArrays(item, limit, `${path}[${i}]`));
    });
  } else if (value !== null && typeof value === "object") {
    for (const [key, val] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      oversized.push(...findOversizedArrays(val, limit, childPath));
    }
  }

  return oversized;
}

/**
 * Enforce per-field size limits on prior_exchange to prevent multi-round
 * accumulation attacks where a single field balloons while others stay small.
 * Returns an error message if any limit is exceeded, null otherwise.
 */
export function validatePriorExchangeSize(prior: PriorExchange): string | null {
  if (prior.claude_position.length > VALIDATION_LIMITS.claudePosition) {
    return `prior_exchange.claude_position too long (${prior.claude_position.length} chars, max ${VALIDATION_LIMITS.claudePosition})`;
  }
  if (prior.claude_response && prior.claude_response.length > VALIDATION_LIMITS.claudeResponse) {
    return `prior_exchange.claude_response too long (${prior.claude_response.length} chars, max ${VALIDATION_LIMITS.claudeResponse})`;
  }
  if (prior.kimi_objections.length > VALIDATION_LIMITS.objections) {
    return `prior_exchange.kimi_objections has too many items (${prior.kimi_objections.length}, max ${VALIDATION_LIMITS.objections})`;
  }
  const oversizedObjection = prior.kimi_objections.find(o => o.length > VALIDATION_LIMITS.objectionItem);
  if (oversizedObjection !== undefined) {
    return `prior_exchange.kimi_objections has an item exceeding ${VALIDATION_LIMITS.objectionItem} chars`;
  }
  if (prior.unresolved_disagreements.length > VALIDATION_LIMITS.disagreements) {
    return `prior_exchange.unresolved_disagreements has too many items (${prior.unresolved_disagreements.length}, max ${VALIDATION_LIMITS.disagreements})`;
  }
  const oversizedDisagreement = prior.unresolved_disagreements.find(d => d.length > VALIDATION_LIMITS.disagreementItem);
  if (oversizedDisagreement !== undefined) {
    return `prior_exchange.unresolved_disagreements has an item exceeding ${VALIDATION_LIMITS.disagreementItem} chars`;
  }

  return null;
}
