import { describe, it, expect } from "vitest";
import { parseStreamJson, buildConsultResult } from "../src/response-parser.js";

// Helper: wrap text as a stream-json assistant message
function assistantMsg(text: string): string {
  return JSON.stringify({ role: "assistant", content: text });
}

// Helper: build a valid ConsultResponse JSON string
function validJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    response: "analysis",
    key_risks: ["risk1"],
    assumptions: ["assumption1"],
    alternatives: ["alternative1"],
    confidence: "high: reason",
    ...overrides,
  });
}

// Helper: end-to-end parse + build
function e2e(text: string) {
  return buildConsultResult(parseStreamJson(assistantMsg(text)));
}

// ============================================================
// extractJson integration tests (via parseStreamJson + buildConsultResult)
// ============================================================

describe("extractJson fallback chain", () => {
  it("parses pure JSON directly", () => {
    const result = e2e(validJson());
    expect(result.parse_ok).toBe(true);
    expect(result.response).toBe("analysis");
  });

  it("extracts JSON from ```json fence", () => {
    const result = e2e("```json\n" + validJson() + "\n```");
    expect(result.parse_ok).toBe(true);
    expect(result.response).toBe("analysis");
  });

  it("extracts JSON with preamble text", () => {
    const result = e2e("Here is my analysis:\n" + validJson());
    expect(result.parse_ok).toBe(true);
    expect(result.response).toBe("analysis");
  });

  it("returns parse_ok false when no JSON present", () => {
    const result = e2e("no json here at all");
    expect(result.parse_ok).toBe(false);
    expect(result.schema_error).toContain("No valid JSON found");
  });

  it("returns parse_ok false when JSON has wrong schema", () => {
    const result = e2e(JSON.stringify({ wrong: "schema" }));
    expect(result.parse_ok).toBe(false);
    expect(result.schema_error).toBeDefined();
  });
});

// ============================================================
// brace-depth extraction: the historically buggy component
// ============================================================

describe("brace-depth JSON extraction", () => {
  it("handles multiple JSON blocks — picks the correct one", () => {
    const example = JSON.stringify({ database: { host: "localhost" } });
    const real = validJson({ response: "real response" });
    const result = e2e("Config:\n" + example + "\n\n" + real);
    expect(result.parse_ok).toBe(true);
    expect(result.response).toBe("real response");
  });

  it("handles quotes in preamble (historical bug: commit 19cea72)", () => {
    const result = e2e(
      'The approach is "insufficient" for reasons:\n' + validJson({ response: "after quoted preamble" })
    );
    expect(result.parse_ok).toBe(true);
    expect(result.response).toBe("after quoted preamble");
  });

  it("handles heavy quoted preamble", () => {
    const result = e2e(
      'Found "critical" issues with the "proposed" approach:\n' + validJson({ response: "after heavy quotes" })
    );
    expect(result.parse_ok).toBe(true);
    expect(result.response).toBe("after heavy quotes");
  });

  it("handles nested braces in JSON string values", () => {
    const result = e2e(validJson({ response: 'use {braces} in "text"' }));
    expect(result.parse_ok).toBe(true);
    expect(result.response).toBe('use {braces} in "text"');
  });

  it("handles escaped quotes in JSON string values", () => {
    const result = e2e(
      validJson({ response: 'nested {"inner": true} test', key_risks: ['risk with "quotes"'] })
    );
    expect(result.parse_ok).toBe(true);
    expect(result.response).toBe('nested {"inner": true} test');
  });

  it("handles unclosed braces — returns parse_ok false", () => {
    const result = e2e('{ "unclosed": true');
    expect(result.parse_ok).toBe(false);
  });

  it("handles empty input", () => {
    const result = e2e("");
    expect(result.parse_ok).toBe(false);
  });
});

// ============================================================
// parseStreamJson: stream message parsing
// ============================================================

describe("parseStreamJson", () => {
  it("parses a complete stream with tool calls", () => {
    const lines = [
      JSON.stringify({
        role: "assistant",
        tool_calls: [{ id: "tc1", type: "function", function: { name: "ReadFile", arguments: '{"path":"test.ts"}' } }],
      }),
      JSON.stringify({ role: "tool", tool_call_id: "tc1", content: "file content here" }),
      assistantMsg(validJson()),
    ].join("\n");

    const raw = parseStreamJson(lines);
    expect(raw.incomplete_trace).toBe(false);
    expect(raw.toolTraces).toHaveLength(1);
    expect(raw.toolTraces[0].tool).toBe("ReadFile");
    expect(raw.finalAssistantMessage).toContain("analysis");
  });

  it("marks incomplete_trace when tool call has no result", () => {
    const lines = [
      JSON.stringify({
        role: "assistant",
        tool_calls: [{ id: "tc1", type: "function", function: { name: "Glob", arguments: '{"pattern":"*"}' } }],
      }),
      // no tool result for tc1
      assistantMsg(validJson()),
    ].join("\n");

    const raw = parseStreamJson(lines);
    expect(raw.incomplete_trace).toBe(true);
    expect(raw.toolTraces).toHaveLength(0);
  });

  it("marks incomplete_trace when no final assistant message", () => {
    const lines = JSON.stringify({
      role: "assistant",
      tool_calls: [{ id: "tc1", type: "function", function: { name: "Glob", arguments: "{}" } }],
    });

    const raw = parseStreamJson(lines);
    expect(raw.incomplete_trace).toBe(true);
    expect(raw.finalAssistantMessage).toBe("");
  });

  it("marks incomplete_trace for unparseable lines", () => {
    const lines = ["not json\n", assistantMsg(validJson())].join("\n");
    const raw = parseStreamJson(lines);
    expect(raw.incomplete_trace).toBe(true);
    expect(raw.finalAssistantMessage).toContain("analysis");
  });

  it("handles content as array of content blocks", () => {
    const msg = JSON.stringify({
      role: "assistant",
      content: [
        { type: "think", think: "thinking..." },
        { type: "text", text: validJson() },
      ],
    });
    const raw = parseStreamJson(msg);
    expect(raw.finalAssistantMessage).toContain("analysis");
  });

  it("truncates tool trace summaries to 800 chars", () => {
    const longContent = "x".repeat(1000);
    const lines = [
      JSON.stringify({
        role: "assistant",
        tool_calls: [{ id: "tc1", type: "function", function: { name: "ReadFile", arguments: "{}" } }],
      }),
      JSON.stringify({ role: "tool", tool_call_id: "tc1", content: longContent }),
      assistantMsg(validJson()),
    ].join("\n");

    const raw = parseStreamJson(lines);
    expect(raw.toolTraces[0].summary.length).toBeLessThanOrEqual(803); // 800 + "..."
  });
});

// ============================================================
// buildConsultResult: final result construction
// ============================================================

describe("buildConsultResult", () => {
  it("returns parse_ok true for valid JSON", () => {
    const raw = parseStreamJson(assistantMsg(validJson()));
    const result = buildConsultResult(raw);
    expect(result.parse_ok).toBe(true);
    expect(result.key_risks).toEqual(["risk1"]);
    expect(result.assumptions).toEqual(["assumption1"]);
    expect(result.alternatives).toEqual(["alternative1"]);
    expect(result.confidence).toBe("high: reason");
  });

  it("returns parse_ok false with schema_error for empty message", () => {
    const result = buildConsultResult({
      finalAssistantMessage: "",
      toolTraces: [],
      incomplete_trace: true,
    });
    expect(result.parse_ok).toBe(false);
    expect(result.schema_error).toContain("No final assistant message");
  });

  it("preserves evidence from tool traces", () => {
    const result = buildConsultResult({
      finalAssistantMessage: validJson(),
      toolTraces: [{ tool: "ReadFile", tool_call_id: "tc1", args: { path: "test.ts" }, summary: "content" }],
      incomplete_trace: false,
    });
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0].tool).toBe("ReadFile");
  });

  it("truncates raw_response_preview to 500 chars", () => {
    const longResponse = "a".repeat(1000);
    const result = buildConsultResult({
      finalAssistantMessage: longResponse,
      toolTraces: [],
      incomplete_trace: false,
    });
    expect(result.raw_response_preview.length).toBeLessThanOrEqual(503);
  });
});
