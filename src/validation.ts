import type { PriorExchange } from "./prompt-builder.js";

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
  const MAX_POSITION = 5000;
  const MAX_RESPONSE = 3000;
  const MAX_OBJECTION_ITEM = 500;
  const MAX_OBJECTIONS = 10;
  const MAX_DISAGREEMENT_ITEM = 500;
  const MAX_DISAGREEMENTS = 10;

  if (prior.claude_position.length > MAX_POSITION) {
    return `prior_exchange.claude_position too long (${prior.claude_position.length} chars, max ${MAX_POSITION})`;
  }
  if (prior.claude_response && prior.claude_response.length > MAX_RESPONSE) {
    return `prior_exchange.claude_response too long (${prior.claude_response.length} chars, max ${MAX_RESPONSE})`;
  }
  if (prior.kimi_objections.length > MAX_OBJECTIONS) {
    return `prior_exchange.kimi_objections has too many items (${prior.kimi_objections.length}, max ${MAX_OBJECTIONS})`;
  }
  const oversizedObjection = prior.kimi_objections.find(o => o.length > MAX_OBJECTION_ITEM);
  if (oversizedObjection !== undefined) {
    return `prior_exchange.kimi_objections has an item exceeding ${MAX_OBJECTION_ITEM} chars`;
  }
  if (prior.unresolved_disagreements.length > MAX_DISAGREEMENTS) {
    return `prior_exchange.unresolved_disagreements has too many items (${prior.unresolved_disagreements.length}, max ${MAX_DISAGREEMENTS})`;
  }
  const oversizedDisagreement = prior.unresolved_disagreements.find(d => d.length > MAX_DISAGREEMENT_ITEM);
  if (oversizedDisagreement !== undefined) {
    return `prior_exchange.unresolved_disagreements has an item exceeding ${MAX_DISAGREEMENT_ITEM} chars`;
  }

  return null;
}
