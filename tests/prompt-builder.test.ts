import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildPrompt, type PriorExchange } from "../src/prompt-builder.js";

describe("buildPrompt", () => {
  it("renders skeptic role template", () => {
    const prompt = buildPrompt("skeptic", "challenge this", {
      proposed_approach: "use REST",
      goal: "build API",
      constraints: ["budget limited"],
      known_risks: ["latency"],
    });
    expect(prompt).toContain("critical reviewer");
    expect(prompt).toContain("challenge this");
    expect(prompt).toContain("use REST");
    expect(prompt).toContain("budget limited");
  });

  it("renders architect role template", () => {
    const prompt = buildPrompt("architect", "review design", {
      current_design: "monolith",
      requirements: ["scalable"],
      alternatives: ["microservices"],
      non_goals: ["mobile"],
      constraints: ["team of 3"],
    });
    expect(prompt).toContain("architecture reviewer");
    expect(prompt).toContain("monolith");
  });

  it("renders debugger role template", () => {
    const prompt = buildPrompt("debugger", "find bug", {
      symptoms: "crash on startup",
      repro_steps: ["npm start", "open browser"],
      observed_logs: "TypeError: undefined",
      expected_behavior: "app loads",
      tried_approaches: ["checked deps"],
    });
    expect(prompt).toContain("debugging specialist");
    expect(prompt).toContain("crash on startup");
    expect(prompt).toContain("1. npm start");
  });

  it("renders judge role template", () => {
    const prompt = buildPrompt("judge", "compare options", {
      options: [
        { name: "Option A", description: "fast", pros: ["speed"], cons: ["cost"] },
        { name: "Option B", description: "cheap", pros: ["price"], cons: ["slow"] },
      ],
      evaluation_criteria: ["performance"],
      priority_weights: "performance > cost",
    });
    expect(prompt).toContain("neutral evaluator");
    expect(prompt).toContain("Option A");
    expect(prompt).toContain("Option B");
  });

  it("handles empty arrays in context", () => {
    const prompt = buildPrompt("skeptic", "test", {
      proposed_approach: "approach",
      goal: "goal",
      constraints: [],
      known_risks: [],
    });
    expect(prompt).toContain("Constraints");
    expect(prompt).toContain("Known Risks");
    // Should not throw
  });

  it("includes JSON output instruction", () => {
    const prompt = buildPrompt("skeptic", "test", {
      proposed_approach: "x",
      goal: "y",
      constraints: [],
      known_risks: [],
    });
    expect(prompt).toContain("single valid JSON object");
    expect(prompt).toContain('"response"');
    expect(prompt).toContain('"key_risks"');
  });

  it("includes language instruction", () => {
    const prompt = buildPrompt("skeptic", "test", {
      proposed_approach: "x",
      goal: "y",
      constraints: [],
      known_risks: [],
    });
    expect(prompt).toContain("SAME LANGUAGE");
  });
});

describe("buildPrompt with priorExchange", () => {
  const baseContext = {
    proposed_approach: "approach",
    goal: "goal",
    constraints: ["c1"],
    known_risks: ["r1"],
  };

  it("appends prior exchange section", () => {
    const prior: PriorExchange = {
      round: 1,
      claude_position: "my position",
      kimi_objections: ["objection 1", "objection 2"],
      unresolved_disagreements: ["disagreement 1"],
    };
    const prompt = buildPrompt("skeptic", "challenge", baseContext, prior);
    expect(prompt).toContain("Prior Discussion (Round 1)");
    expect(prompt).toContain("my position");
    expect(prompt).toContain("objection 1");
    expect(prompt).toContain("disagreement 1");
    expect(prompt).toContain("NEW evidence");
  });

  it("includes claude_response when provided", () => {
    const prior: PriorExchange = {
      round: 2,
      claude_position: "position",
      kimi_objections: ["obj"],
      claude_response: "my response to objections",
      unresolved_disagreements: [],
    };
    const prompt = buildPrompt("skeptic", "test", baseContext, prior);
    expect(prompt).toContain("Claude's Response to Your Objections");
    expect(prompt).toContain("my response to objections");
  });

  it("omits claude_response section when not provided", () => {
    const prior: PriorExchange = {
      round: 1,
      claude_position: "pos",
      kimi_objections: ["obj"],
      unresolved_disagreements: [],
    };
    const prompt = buildPrompt("skeptic", "test", baseContext, prior);
    expect(prompt).not.toContain("Claude's Response to Your Objections");
  });

  it("omits unresolved section when empty", () => {
    const prior: PriorExchange = {
      round: 1,
      claude_position: "pos",
      kimi_objections: ["obj"],
      unresolved_disagreements: [],
    };
    const prompt = buildPrompt("skeptic", "test", baseContext, prior);
    expect(prompt).not.toContain("Unresolved Disagreements");
  });
});

describe("LANGUAGE_INSTRUCTION env var", () => {
  const originalEnv = process.env.KIMI_BRIDGE_LANG;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.KIMI_BRIDGE_LANG;
    } else {
      process.env.KIMI_BRIDGE_LANG = originalEnv;
    }
  });

  it("defaults to 'SAME LANGUAGE' when KIMI_BRIDGE_LANG is not set", () => {
    // LANGUAGE_INSTRUCTION is evaluated at module load time, so we test the default
    const prompt = buildPrompt("skeptic", "test", {
      proposed_approach: "x",
      goal: "y",
      constraints: [],
      known_risks: [],
    });
    // If KIMI_BRIDGE_LANG was not set at load time, expect default instruction
    if (!originalEnv) {
      expect(prompt).toContain("SAME LANGUAGE");
    }
  });
});
