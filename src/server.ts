import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import path from "path";
import fs from "fs";
import { executeKimi, KimiRetryableError } from "./kimi-client.js";
import { buildPrompt, CONTEXT_SCHEMAS, PriorExchangeSchema, type Role, type RoleContext, type PriorExchange } from "./prompt-builder.js";
import { buildConsultResult, type ConsultResult } from "./response-parser.js";
import { findOversizedArrays, validatePriorExchangeSize } from "./validation.js";

// --- Opt-in switches ---

const toolEnabled = process.env.KIMI_BRIDGE_TOOL_ENABLED === "1";
const autoEnabled = process.env.KIMI_BRIDGE_AUTO_ENABLED === "1";

// --- Server instructions ---

const AUTO_TRIGGER_INSTRUCTIONS = `Kimi Bridge is a challenge-loop consultant. Claude leads, Kimi challenges. Kimi can read code files and search the web — it cannot execute commands or modify files. working_directory must be an absolute path.

## Core Protocol: Claude-Led Challenge Loop

1. **Claude forms a position first.** Before calling consult_kimi, you MUST have your own proposal, hypothesis, or approach ready.
2. **Send your position to Kimi for challenge.** Default role: "skeptic". Include your proposal in the message field. Kimi will try to find flaws, risks, and missed alternatives.
3. **Present results using this structured format (MANDATORY):**

   **a. Summary Dashboard** — A brief overview so the user gets the gist in 5 seconds:
      - Show a table or header: confidence level (from "confidence"), count of risks/assumptions/alternatives
      - "Claude's position:" — your original proposal (1-2 sentences)
      - "Quick verdict:" — 1 sentence: do you broadly adopt, partially adopt, or reject Kimi's overall argument?

   **b. Risk Analysis (inline adjudication)** — For EACH item in "key_risks":
      - Quote the risk verbatim
      - Immediately below it, state: ADOPT or REJECT + 1-sentence reason
      Do NOT batch all risks first then adjudicate later. Each risk gets its own inline judgment.

   **c. Assumptions** — List every item from "assumptions" verbatim. If any assumption is incorrect, note it inline.

   **d. Alternatives** — List every item from "alternatives" verbatim. For each, add 1 sentence: viable or not, and why.

   **e. Evidence** — Note which files Kimi read and what web searches it performed (from "evidence"), separating code evidence from web evidence.

   **f. Kimi's Full Analysis** — Under a separate heading at the end, quote the "response" field IN FULL, verbatim, as a blockquote. Do NOT summarize or paraphrase. This is the raw unedited analysis for users who want the complete picture. Users who got what they need from the structured sections above can skip this.

4. **Round 2: Send your adjudication back to Kimi (MANDATORY unless Round 1 had zero rejected points).** Use prior_exchange to pass structured context. Kimi will challenge your rejections with new evidence or arguments. Then present Round 2 results using the same structured format above.
5. **Round 3 (optional): Only if Kimi raised genuinely new high-value arguments in Round 2 that were not present in Round 1.** If Kimi is repeating previous points or only rephrasing, STOP and move to final decision.
6. **Present final decision.** Claude is the final arbiter. End with: adopted points, rejected points, unresolved disagreements (if any), and your final recommendation. Kimi does NOT need to agree — Claude decides.

## Round Rules (MANDATORY)
- **Minimum 2 rounds** — You MUST do Round 2 unless Round 1 resulted in zero rejected points (full agreement).
- **Maximum 3 rounds** — Hard ceiling. After Round 3, converge regardless of disagreement.
- **Early stop after Round 2** — Allowed ONLY if Kimi's Round 2 response contains no new arguments (just repeats or rephrases Round 1 points).
- **Claude is the final arbiter** — After the last round, Claude makes the final decision. Unresolved disagreements are documented but do not block the decision.

## When to Trigger
Proactively call consult_kimi when you have formed a position AND:
- The decision is high-risk or hard to reverse → "skeptic" (default)
- You are debugging and have a root-cause hypothesis after 2+ failed attempts → "debugger" to challenge your hypothesis
- You and the user have 2+ viable approaches and need comparison → "judge"
- You have NOT yet formed a defensible proposal and need external design input → "architect" (use sparingly)

Do NOT call consult_kimi for: simple edits, low-risk changes, documentation lookups, or when you have high confidence and the change is easily reversible.

## prior_exchange Field
When making a follow-up call (round 2+), pass prior_exchange with structured context:
{ round, claude_position, kimi_objections, claude_response, unresolved_disagreements }
This keeps Kimi focused on unresolved points without prompt bloat.`;

const MANUAL_ONLY_INSTRUCTIONS = `Kimi Bridge is a challenge-loop consultant. Claude leads with a position, Kimi challenges it. Only call consult_kimi when the user explicitly asks (e.g., "ask Kimi", "get a second opinion", "let Kimi review this"). When called, present results as: (1) Summary dashboard with confidence, risk/assumption/alternative counts, and your quick verdict; (2) Each risk quoted verbatim with inline ADOPT/REJECT adjudication; (3) Assumptions and alternatives listed verbatim with brief assessments; (4) Evidence sources; (5) Kimi's full "response" field quoted verbatim under a separate heading at the end. Minimum 2 rounds (unless Round 1 has zero rejections), maximum 3 rounds. Claude is the final arbiter.`;

const DISABLED_INSTRUCTIONS = `Kimi Bridge is installed but disabled. Set KIMI_BRIDGE_TOOL_ENABLED=1 to enable.`;


// --- Tool handler ---

async function consultHandler(params: {
  role: string;
  message: string;
  context: Record<string, unknown>;
  working_directory: string;
  prior_exchange?: Record<string, unknown>;
}): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const role = params.role as Role;

  // Validate working_directory is absolute and exists
  if (!path.isAbsolute(params.working_directory)) {
    return {
      content: [{ type: "text", text: "Error: working_directory must be an absolute path." }],
      isError: true,
    };
  }

  if (!fs.existsSync(params.working_directory)) {
    return {
      content: [{ type: "text", text: `Error: working_directory does not exist: ${params.working_directory}` }],
      isError: true,
    };
  }

  // Validate input size — prevent excessive token consumption
  const MAX_MESSAGE_LENGTH = 10_000;
  if (params.message.length > MAX_MESSAGE_LENGTH) {
    return {
      content: [{
        type: "text",
        text: `Error: message is too long (${params.message.length} chars, max ${MAX_MESSAGE_LENGTH}). Please summarize your request.`,
      }],
      isError: true,
    };
  }

  // Validate context against role-specific schema
  const contextSchema = CONTEXT_SCHEMAS[role];
  const contextResult = contextSchema.safeParse(params.context);
  if (!contextResult.success) {
    return {
      content: [{
        type: "text",
        text: `Error: Invalid context for role "${role}". ${contextResult.error.message}`,
      }],
      isError: true,
    };
  }

  // Validate context array sizes recursively — catches nested arrays
  // like judge.options[].pros/cons that would otherwise bypass top-level checks
  const MAX_ARRAY_ITEMS = 20;
  const oversizedArrays = findOversizedArrays(contextResult.data, MAX_ARRAY_ITEMS);
  if (oversizedArrays.length > 0) {
    return {
      content: [{
        type: "text",
        text: `Error: context arrays exceed ${MAX_ARRAY_ITEMS} items: ${oversizedArrays.join(", ")}. Please consolidate.`,
      }],
      isError: true,
    };
  }

  // Validate prior_exchange if provided
  let priorExchange: PriorExchange | undefined;
  if (params.prior_exchange) {
    const priorResult = PriorExchangeSchema.safeParse(params.prior_exchange);
    if (!priorResult.success) {
      return {
        content: [{
          type: "text",
          text: `Error: Invalid prior_exchange. ${priorResult.error.message}`,
        }],
        isError: true,
      };
    }

    // Per-field size limits on prior_exchange (prevents multi-round accumulation attacks)
    const sizeError = validatePriorExchangeSize(priorResult.data);
    if (sizeError) {
      return {
        content: [{ type: "text", text: `Error: ${sizeError}` }],
        isError: true,
      };
    }

    priorExchange = priorResult.data;
  }

  // Build the prompt
  const prompt = buildPrompt(role, params.message, contextResult.data as RoleContext, priorExchange);

  // Execute Kimi
  let result: ConsultResult;
  try {
    const rawOutput = await executeKimi(prompt, params.working_directory);
    result = buildConsultResult(rawOutput);
  } catch (err) {
    if (err instanceof KimiRetryableError) {
      return {
        content: [{
          type: "text",
          text: `Kimi encountered a retryable error. You may try again.\nError: ${err.message}`,
        }],
        isError: true,
      };
    }
    return {
      content: [{
        type: "text",
        text: `Kimi consultation failed: ${err instanceof Error ? err.message : String(err)}`,
      }],
      isError: true,
    };
  }

  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
  };
}

// --- Server setup ---

const instructions = !toolEnabled
  ? DISABLED_INSTRUCTIONS
  : autoEnabled
    ? AUTO_TRIGGER_INSTRUCTIONS
    : MANUAL_ONLY_INSTRUCTIONS;

const server = new McpServer(
  { name: "kimi-bridge", version: "0.1.0" },
  { instructions }
);

if (toolEnabled) {
  server.tool(
    "consult_kimi",
    `Challenge-loop consultation with Kimi. Claude leads with a position; Kimi challenges it. Default flow: Claude forms proposal → sends to Kimi as skeptic → shows objections to user → adjudicates. Use prior_exchange for follow-up rounds (max 2 rounds). Returns structured findings including risks, assumptions, alternatives, and evidence from actual file reads and web research.`,
    {
      role: z.enum(["skeptic", "architect", "debugger", "judge"])
        .describe("Consultant role. skeptic (default, challenge Claude's proposal), architect (external design input when Claude lacks a proposal), debugger (challenge root-cause hypothesis), judge (compare 2+ approaches)"),
      message: z.string()
        .describe("Claude's proposal/position to be challenged, or consultation question"),
      context: z.record(z.unknown())
        .describe("Role-specific structured context. skeptic: {proposed_approach, goal, constraints[], known_risks[]}. architect: {current_design, requirements[], alternatives[], non_goals[], constraints[]}. debugger: {symptoms, repro_steps[], observed_logs, expected_behavior, tried_approaches[]}. judge: {options[{name, description, pros[], cons[]}], evaluation_criteria[], priority_weights}"),
      working_directory: z.string()
        .describe("Absolute path to the project directory for Kimi to analyze"),
      prior_exchange: z.record(z.unknown()).optional()
        .describe("Structured context from previous round. {round: number, claude_position: string, kimi_objections: string[], claude_response?: string, unresolved_disagreements: string[]}. Required for round 2+."),
    },
    consultHandler
  );
}

// --- Start server ---

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  if (process.env.KIMI_BRIDGE_DEBUG === "1") {
    process.stderr.write(
      `[kimi-bridge] Started. tool=${toolEnabled} auto=${autoEnabled}\n`
    );
  }
}

main().catch((err) => {
  process.stderr.write(`[kimi-bridge] Fatal: ${err}\n`);
  process.exit(1);
});
