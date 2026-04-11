import { describe, it, expect } from "vitest";
import { findOversizedArrays, validatePriorExchangeSize } from "../src/validation.js";
import type { PriorExchange } from "../src/prompt-builder.js";

describe("findOversizedArrays", () => {
  it("returns empty when no arrays exceed limit", () => {
    const ctx = {
      constraints: ["a", "b", "c"],
      known_risks: ["x"],
    };
    expect(findOversizedArrays(ctx, 20)).toEqual([]);
  });

  it("detects top-level oversized array", () => {
    const ctx = {
      constraints: Array(25).fill("item"),
      known_risks: ["x"],
    };
    const result = findOversizedArrays(ctx, 20);
    expect(result).toHaveLength(1);
    expect(result[0]).toContain("constraints");
    expect(result[0]).toContain("25 items");
  });

  it("detects nested oversized array (judge.options[].pros)", () => {
    const ctx = {
      options: [
        { name: "A", description: "fast", pros: Array(25).fill("p"), cons: ["c"] },
        { name: "B", description: "slow", pros: ["p"], cons: ["c"] },
      ],
      evaluation_criteria: ["perf"],
      priority_weights: "perf > cost",
    };
    const result = findOversizedArrays(ctx, 20);
    expect(result).toHaveLength(1);
    expect(result[0]).toContain("options[0].pros");
    expect(result[0]).toContain("25 items");
  });

  it("detects multiple oversized arrays across nesting levels", () => {
    const ctx = {
      options: [
        { name: "A", description: "x", pros: Array(25).fill("p"), cons: Array(30).fill("c") },
      ],
      criteria: Array(50).fill("crit"),
    };
    const result = findOversizedArrays(ctx, 20);
    expect(result).toHaveLength(3);
    expect(result.some(r => r.includes("options[0].pros"))).toBe(true);
    expect(result.some(r => r.includes("options[0].cons"))).toBe(true);
    expect(result.some(r => r.includes("criteria"))).toBe(true);
  });

  it("handles exactly-at-limit arrays as ok", () => {
    const ctx = { arr: Array(20).fill("x") };
    expect(findOversizedArrays(ctx, 20)).toEqual([]);
  });

  it("handles non-object primitives gracefully", () => {
    expect(findOversizedArrays("string", 20)).toEqual([]);
    expect(findOversizedArrays(42, 20)).toEqual([]);
    expect(findOversizedArrays(null, 20)).toEqual([]);
    expect(findOversizedArrays(undefined, 20)).toEqual([]);
  });
});

describe("validatePriorExchangeSize", () => {
  const valid: PriorExchange = {
    round: 1,
    claude_position: "short position",
    kimi_objections: ["obj1", "obj2"],
    claude_response: "short response",
    unresolved_disagreements: ["d1"],
  };

  it("returns null for valid prior_exchange", () => {
    expect(validatePriorExchangeSize(valid)).toBeNull();
  });

  it("rejects claude_position over 5000 chars", () => {
    const prior: PriorExchange = { ...valid, claude_position: "x".repeat(5001) };
    const err = validatePriorExchangeSize(prior);
    expect(err).toContain("claude_position too long");
    expect(err).toContain("5001");
  });

  it("accepts claude_position exactly at 5000 chars", () => {
    const prior: PriorExchange = { ...valid, claude_position: "x".repeat(5000) };
    expect(validatePriorExchangeSize(prior)).toBeNull();
  });

  it("rejects claude_response over 3000 chars", () => {
    const prior: PriorExchange = { ...valid, claude_response: "x".repeat(3001) };
    expect(validatePriorExchangeSize(prior)).toContain("claude_response too long");
  });

  it("allows undefined claude_response", () => {
    const prior: PriorExchange = { ...valid, claude_response: undefined };
    expect(validatePriorExchangeSize(prior)).toBeNull();
  });

  it("rejects kimi_objections with >10 items", () => {
    const prior: PriorExchange = { ...valid, kimi_objections: Array(11).fill("obj") };
    expect(validatePriorExchangeSize(prior)).toContain("kimi_objections has too many items");
  });

  it("rejects kimi_objections with an item over 500 chars", () => {
    const prior: PriorExchange = { ...valid, kimi_objections: ["ok", "x".repeat(501)] };
    expect(validatePriorExchangeSize(prior)).toContain("kimi_objections has an item exceeding 500");
  });

  it("rejects unresolved_disagreements with >10 items", () => {
    const prior: PriorExchange = { ...valid, unresolved_disagreements: Array(11).fill("d") };
    expect(validatePriorExchangeSize(prior)).toContain("unresolved_disagreements has too many items");
  });

  it("rejects unresolved_disagreements with an item over 500 chars", () => {
    const prior: PriorExchange = { ...valid, unresolved_disagreements: ["x".repeat(501)] };
    expect(validatePriorExchangeSize(prior)).toContain("unresolved_disagreements has an item exceeding 500");
  });

  it("catches the single-field accumulation attack Kimi identified", () => {
    // Kimi's scenario: one field near-max, others tiny, total sum would pass
    // but the single oversized field should still be rejected
    const prior: PriorExchange = {
      round: 2,
      claude_position: "x".repeat(19999), // way over individual limit
      kimi_objections: ["a"], // tiny
      unresolved_disagreements: [], // empty
    };
    expect(validatePriorExchangeSize(prior)).toContain("claude_position too long");
  });
});
