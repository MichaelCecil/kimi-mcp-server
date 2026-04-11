import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import path from "path";
import fs from "fs";
import { executeKimi, KimiRetryableError, shutdownKimi } from "./kimi-client.js";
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
3. **Present results using this structured format (MANDATORY).** Use emoji icons consistently — Claude Code terminal supports them. All symbols below are required for visual consistency.

   **Pre-flight warning:** If the result has \`incomplete_trace: true\`, you MUST insert this warning BEFORE section (a), not in the Evidence section:
   > ⚠️ **Warning: Kimi's tool trace was incomplete.** Some file reads or web searches had missing results. The analysis below may be based on partial evidence — treat conclusions with extra caution.

   **Round continuation header (Round 2+ only, MANDATORY).** For Round 2 and Round 3, prepend this block BEFORE section (a):
   \`\`\`
   ═══════════════════════════════════════
   ### 🔄 Round N — Continuation
   ═══════════════════════════════════════

   **Round N-1 recap:**
   - ✅ Adopted: [title-level list, e.g., "Risk 1 (thread safety), Assumption 2"]
   - ❌ Rejected: [title-level list]
   - 🟡 Partially adopted: [title-level list, if any]

   **This round focuses on:** [1 sentence: Kimi's counter-arguments to the rejected points]
   \`\`\`
   Keep the recap at TITLE level only (do not re-explain details). Cross-reference prior_exchange data for accuracy.

   **a. Summary Dashboard** — Visual overview so the user gets the gist in 5 seconds:
   \`\`\`
   ### 📊 Consultation Overview

   **Confidence:** 🟢 high / 🟡 medium / 🔴 low — [confidence field reason]
   **Claude's Position:** [your original proposal, 1-2 sentences]
   **Quick Verdict:** ✅ adopt / 🟡 partial / ❌ reject — [1 sentence overall take]

   | Dimension | Count | Status |
   |-----------|-------|--------|
   | ⚠️ Risks | N | ✅ X adopted ❌ Y rejected 🟡 Z partial |
   | 💭 Assumptions | N | [brief status] |
   | 🔀 Alternatives | N | [brief status] |
   \`\`\`
   Confidence icon rule: 🟢 for "high", 🟡 for "medium", 🔴 for "low" (parse from the confidence field prefix).

   **b. Risk Analysis (inline adjudication)** — For EACH item in "key_risks":
      - Quote the risk verbatim prefixed with ⚠️
      - Immediately below, state: ✅ **ADOPT** / ❌ **REJECT** / 🟡 **PARTIAL** + 1-sentence reason
      - Use 🟡 PARTIAL ONLY when the verdict truly cannot be binary (e.g., "risk is valid but severity overstated"). Default to ✅ or ❌.
      - Do NOT batch all risks first then adjudicate later. Each risk gets its own inline judgment.

   **c. Assumptions** — List every item from "assumptions" verbatim with 💭 prefix. If any assumption is incorrect, note it inline.

   **d. Alternatives** — List every item from "alternatives" verbatim with 🔀 prefix. For each, add 1 sentence: viable or not, and why.

   **e. Evidence** — Group by source type with icons. Preserve all file paths and do NOT deduplicate across different read offsets:
   \`\`\`
   ### 📋 Evidence

   **📁 Code files (N reads, M unique):**
   - \`path/to/file.ts\` (read X times: describe differences if any)

   **🔎 Code searches (N):**
   - Grep "pattern" in src/
   - Glob "src/**/*.ts"

   **🌐 Web research (N):**
   - Search: "query text"
   - Fetch: url
   \`\`\`
   If the user asks about a specific piece of evidence, you may reference the corresponding 800-char summary from the ToolTrace.

   **f. Kimi's Full Analysis (verbatim, REQUIRED)** — Under a clearly separated heading at the end:
   \`\`\`
   ════════════════════════════════════════
   ### 📄 Kimi's Full Analysis
   ════════════════════════════════════════

   > [response field in FULL, verbatim, as blockquote — do NOT summarize, paraphrase, or omit any content]
   \`\`\`
   This section is MANDATORY and must contain the complete response field. Do NOT label it as "skippable" — the verbatim requirement is a core invariant.

4. **Round 2: Send your adjudication back to Kimi (MANDATORY unless Round 1 had zero rejected points).** Use prior_exchange to pass structured context. Kimi will challenge your rejections with new evidence or arguments. Then present Round 2 results using the same structured format above (including the Round continuation header).
5. **Round 3 (optional): Only if Kimi raised genuinely new high-value arguments in Round 2 that were not present in Round 1.** If Kimi is repeating previous points or only rephrasing, STOP and move to final decision.
6. **Present final decision** under a visual heading \`### 🎯 Final Decision\`. Claude is the final arbiter. End with: adopted points, rejected points, unresolved disagreements (if any), and your final recommendation. Kimi does NOT need to agree — Claude decides.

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

## Plan Mode (MANDATORY)
Plan mode does NOT exempt you from challenge-loop triggering. consult_kimi is a read-only operation (Kimi cannot write files or execute commands) and is fully permitted in plan mode. Plan mode is in fact the MOST common scenario for design decisions — exactly when the challenge loop is most valuable.

If your planning task matches any trigger condition above (design decisions, multi-component architecture, technology choices, major refactors, data migrations), you MUST:
1. Form your own plan first (draft it in the plan file)
2. Run the challenge loop BEFORE calling ExitPlanMode — not after user approval
3. Update the plan file with the Kimi-refined approach
4. Only then call ExitPlanMode

Do NOT defer the challenge loop to "after approval" — by then the user has committed to the plan and will view changes as friction.

## prior_exchange Field
When making a follow-up call (round 2+), pass prior_exchange with structured context:
{ round, claude_position, kimi_objections, claude_response, unresolved_disagreements }
This keeps Kimi focused on unresolved points without prompt bloat.`;

const MANUAL_ONLY_INSTRUCTIONS = `Kimi Bridge is a challenge-loop consultant. Claude leads with a position, Kimi challenges it. Only call consult_kimi when the user explicitly asks (e.g., "ask Kimi", "get a second opinion", "let Kimi review this"). When called, present results with visual polish using emoji icons: (0) If incomplete_trace, show ⚠️ warning at top; (1) For Round 2+, start with 🔄 Round N continuation header recapping prior adjudication; (2) 📊 Summary dashboard with 🟢/🟡/🔴 confidence icon and counts table; (3) ⚠️ Risks with inline ✅ ADOPT / ❌ REJECT / 🟡 PARTIAL verdicts; (4) 💭 Assumptions and 🔀 Alternatives verbatim with assessments; (5) 📋 Evidence grouped by 📁 code files / 🔎 searches / 🌐 web; (6) 📄 Kimi's Full Analysis section at the end with response field verbatim (MANDATORY, not skippable); (7) 🎯 Final Decision heading. Minimum 2 rounds (unless Round 1 has zero rejections), maximum 3 rounds. Claude is the final arbiter.`;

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

/**
 * Graceful shutdown: kill active Kimi subprocesses (SIGTERM → 5s → SIGKILL),
 * close the MCP transport cleanly, then exit. Without this, child processes
 * become orphans when Claude Code kills the parent mid-consultation.
 */
let shuttingDown = false;
async function handleShutdown(signal: string): Promise<void> {
  if (shuttingDown) return; // guard against concurrent SIGINT + SIGTERM
  shuttingDown = true;

  if (process.env.KIMI_BRIDGE_DEBUG === "1") {
    process.stderr.write(`[kimi-bridge] Received ${signal}, shutting down...\n`);
  }

  try {
    await shutdownKimi();
    await server.close();
  } catch (err) {
    if (process.env.KIMI_BRIDGE_DEBUG === "1") {
      process.stderr.write(`[kimi-bridge] Shutdown error: ${err}\n`);
    }
  }
  process.exit(0);
}

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  process.on("SIGINT", () => { void handleShutdown("SIGINT"); });
  process.on("SIGTERM", () => { void handleShutdown("SIGTERM"); });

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
