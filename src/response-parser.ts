import { z } from "zod";

// --- Stream-JSON message types ---

interface ToolCallEntry {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ContentBlock {
  type: string;
  text?: string;
  think?: string;
}

interface StreamMessage {
  role: string;
  content?: string | ContentBlock[];
  tool_calls?: ToolCallEntry[];
  tool_call_id?: string;
}

/**
 * Extract text content from a stream message's content field.
 * Content can be a plain string or an array of content blocks.
 * For arrays, concatenate all "text" type blocks (skip "think" blocks).
 */
function extractTextContent(content: string | ContentBlock[] | undefined): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter(block => block.type === "text" && block.text)
      .map(block => block.text!)
      .join("\n");
  }
  return "";
}

// --- Parsed output types ---

export interface ToolTrace {
  tool: string;
  tool_call_id: string;
  args: Record<string, unknown>;
  summary: string;
}

export interface KimiRawOutput {
  finalAssistantMessage: string;
  toolTraces: ToolTrace[];
  incomplete_trace: boolean;
}

export interface ConsultResult {
  parse_ok: boolean;
  response: string;
  key_risks: string[];
  assumptions: string[];
  alternatives: string[];
  evidence: ToolTrace[];
  confidence: string;
  raw_response_preview: string;
  incomplete_trace: boolean;
  schema_error?: string;
}

// --- Zod schema for Kimi's JSON output ---

const ConsultResponseSchema = z.object({
  response: z.string(),
  key_risks: z.array(z.string()),
  assumptions: z.array(z.string()),
  alternatives: z.array(z.string()),
  confidence: z.string(),
});

// --- Helpers ---

function truncate(s: string, maxLen: number): string {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + "...";
}

function tryParseJson(line: string): StreamMessage | null {
  try {
    return JSON.parse(line) as StreamMessage;
  } catch {
    return null;
  }
}

/**
 * Find all top-level {...} blocks by tracking brace depth.
 * Handles nested braces and skips braces inside JSON strings.
 * Returns candidates in reverse order (last block first) since
 * the target JSON is typically the final output.
 */
function extractTopLevelBraceBlocks(text: string): string[] {
  const blocks: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (escape) {
      escape = false;
      continue;
    }

    if (ch === "\\" && inString) {
      escape = true;
      continue;
    }

    // Only track string state inside JSON objects (depth > 0).
    // Quotes in preamble text (depth 0) are ignored so they don't
    // swallow subsequent braces.
    if (ch === '"' && depth > 0) {
      inString = !inString;
      continue;
    }

    if (inString) continue;

    if (ch === "{") {
      if (depth === 0) {
        start = i;
        inString = false; // reset string state at block boundary
      }
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        blocks.push(text.slice(start, i + 1));
        start = -1;
        inString = false;
      }
    }
  }

  // Return last block first — the target JSON is usually at the end
  return blocks.reverse();
}

function extractJson(text: string): unknown {
  // Try direct parse first
  try {
    return JSON.parse(text);
  } catch {
    // noop
  }

  // Try extracting from ```json ... ``` fences
  const fenceMatch = text.match(/```json\s*([\s\S]*?)```/);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // noop
    }
  }

  // Extract all top-level {...} blocks via brace-depth counting, then try each
  for (const candidate of extractTopLevelBraceBlocks(text)) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next candidate
    }
  }

  throw new Error("No valid JSON found in response");
}

// --- Core parsing ---

export function parseStreamJson(raw: string): KimiRawOutput {
  const lines = raw.split("\n").filter(l => l.trim());
  let incomplete_trace = false;

  // Parse all lines, track failures
  const messages: StreamMessage[] = [];
  for (const line of lines) {
    const msg = tryParseJson(line);
    if (msg) {
      messages.push(msg);
    } else {
      incomplete_trace = true;
    }
  }

  // Collect tool_calls (from assistant messages with tool_calls field)
  const pendingCalls = new Map<string, { name: string; args: Record<string, unknown> }>();
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments);
        } catch {
          // keep empty args
        }
        pendingCalls.set(tc.id, { name: tc.function.name, args });
      }
    }
  }

  // Collect tool results (role=tool with tool_call_id)
  const toolResults = new Map<string, string>();
  for (const msg of messages) {
    if (msg.role === "tool" && msg.tool_call_id && msg.content) {
      toolResults.set(msg.tool_call_id, extractTextContent(msg.content));
    }
  }

  // Pair calls with results
  const toolTraces: ToolTrace[] = [];
  for (const [callId, call] of pendingCalls) {
    const result = toolResults.get(callId);
    if (result !== undefined) {
      toolTraces.push({
        tool: call.name,
        tool_call_id: callId,
        args: call.args,
        summary: truncate(result, 800),
      });
    } else {
      incomplete_trace = true;
    }
  }

  // Find the final assistant message (last assistant msg without tool_calls)
  let finalAssistantMessage = "";
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === "assistant" && !msg.tool_calls && msg.content) {
      finalAssistantMessage = extractTextContent(msg.content);
      break;
    }
  }

  if (!finalAssistantMessage) {
    incomplete_trace = true;
  }

  return { finalAssistantMessage, toolTraces, incomplete_trace };
}

export function buildConsultResult(raw: KimiRawOutput): ConsultResult {
  const evidence = raw.toolTraces;
  const preview = truncate(raw.finalAssistantMessage, 500);

  if (!raw.finalAssistantMessage) {
    return {
      parse_ok: false,
      response: "",
      key_risks: [],
      assumptions: [],
      alternatives: [],
      evidence,
      confidence: "",
      raw_response_preview: preview,
      incomplete_trace: raw.incomplete_trace,
      schema_error: "No final assistant message found in Kimi output",
    };
  }

  try {
    const json = extractJson(raw.finalAssistantMessage);
    const parsed = ConsultResponseSchema.parse(json);
    return {
      parse_ok: true,
      response: parsed.response,
      key_risks: parsed.key_risks,
      assumptions: parsed.assumptions,
      alternatives: parsed.alternatives,
      evidence,
      confidence: parsed.confidence,
      raw_response_preview: preview,
      incomplete_trace: raw.incomplete_trace,
    };
  } catch (err) {
    return {
      parse_ok: false,
      response: "",
      key_risks: [],
      assumptions: [],
      alternatives: [],
      evidence,
      confidence: "",
      raw_response_preview: preview,
      incomplete_trace: raw.incomplete_trace,
      schema_error: err instanceof Error ? err.message : String(err),
    };
  }
}
