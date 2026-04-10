import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import path from "path";
import { executeKimi, KimiRetryableError } from "./kimi-client.js";
import { buildPrompt, type Role, type RoleContext } from "./prompt-builder.js";
import { buildConsultResult, type ConsultResult } from "./response-parser.js";

// --- Opt-in switches ---

const toolEnabled = process.env.KIMI_BRIDGE_TOOL_ENABLED === "1";
const autoEnabled = process.env.KIMI_BRIDGE_AUTO_ENABLED === "1";

// --- Server instructions ---

const AUTO_TRIGGER_INSTRUCTIONS = `Kimi Bridge is a structured read-only consultant bridge. Kimi can read code files and search the web for additional context — it cannot execute commands or modify files. working_directory must be an absolute path.

You should PROACTIVELY call consult_kimi in these scenarios:
1. Design work involving multi-component interactions or technology choices → use "architect" role
2. Bug investigation after 2+ failed attempts → use "debugger" role
3. Choosing between 2+ viable approaches → use "judge" role
4. Before major architectural changes or data migrations → use "skeptic" role

Do NOT call consult_kimi for: simple edits, low-risk tasks, documentation lookups.

After each call: check parse_ok, review evidence and key_risks, report key findings and disagreements to the user.`;

const MANUAL_ONLY_INSTRUCTIONS = `Kimi Bridge is available for code consultation. Kimi can read code files and search the web. Only call consult_kimi when the user explicitly asks for it (e.g., "ask Kimi", "get a second opinion", "let Kimi review this").`;

const DISABLED_INSTRUCTIONS = `Kimi Bridge is installed but disabled. Set KIMI_BRIDGE_TOOL_ENABLED=1 to enable.`;

// --- Zod schemas for tool parameters ---

const SkepticContextSchema = z.object({
  proposed_approach: z.string().describe("The approach being reviewed"),
  goal: z.string().describe("What this approach aims to achieve"),
  constraints: z.array(z.string()).describe("Known constraints"),
  known_risks: z.array(z.string()).describe("Already identified risks"),
});

const ArchitectContextSchema = z.object({
  current_design: z.string().describe("Description of the current/proposed design"),
  requirements: z.array(z.string()).describe("Requirements the design must meet"),
  alternatives: z.array(z.string()).describe("Alternative approaches already considered"),
  non_goals: z.array(z.string()).describe("Things explicitly out of scope"),
  constraints: z.array(z.string()).describe("Technical or business constraints"),
});

const DebuggerContextSchema = z.object({
  symptoms: z.string().describe("What is going wrong"),
  repro_steps: z.array(z.string()).describe("Steps to reproduce"),
  observed_logs: z.string().describe("Relevant error messages or logs"),
  expected_behavior: z.string().describe("What should happen instead"),
  tried_approaches: z.array(z.string()).describe("Debugging steps already attempted"),
});

const JudgeOptionSchema = z.object({
  name: z.string(),
  description: z.string(),
  pros: z.array(z.string()),
  cons: z.array(z.string()),
});

const JudgeContextSchema = z.object({
  options: z.array(JudgeOptionSchema).describe("Options to evaluate"),
  evaluation_criteria: z.array(z.string()).describe("Criteria for evaluation"),
  priority_weights: z.string().describe("How to weigh different criteria"),
});

// Map role to its context schema for validation
const CONTEXT_SCHEMAS: Record<Role, z.ZodType> = {
  skeptic: SkepticContextSchema,
  architect: ArchitectContextSchema,
  debugger: DebuggerContextSchema,
  judge: JudgeContextSchema,
};

// --- Tool handler ---

async function consultHandler(params: {
  role: string;
  message: string;
  context: Record<string, unknown>;
  working_directory: string;
}): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const role = params.role as Role;

  // Validate working_directory is absolute
  if (!path.isAbsolute(params.working_directory)) {
    return {
      content: [{ type: "text", text: "Error: working_directory must be an absolute path." }],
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

  // Build the prompt
  const prompt = buildPrompt(role, params.message, contextResult.data as RoleContext);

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
    `Consult Kimi (another AI model) as a structured read-only code analyst. Kimi will read project files and search the web for relevant context (documentation, known issues, best practices) to provide analysis from a specific role perspective. Returns structured findings including risks, assumptions, alternatives, and evidence from actual file reads and web research.`,
    {
      role: z.enum(["skeptic", "architect", "debugger", "judge"])
        .describe("Consultant role: skeptic (challenge assumptions), architect (design review), debugger (root cause analysis), judge (compare options)"),
      message: z.string()
        .describe("Your consultation question or request"),
      context: z.record(z.unknown())
        .describe("Role-specific structured context. skeptic: {proposed_approach, goal, constraints[], known_risks[]}. architect: {current_design, requirements[], alternatives[], non_goals[], constraints[]}. debugger: {symptoms, repro_steps[], observed_logs, expected_behavior, tried_approaches[]}. judge: {options[{name, description, pros[], cons[]}], evaluation_criteria[], priority_weights}"),
      working_directory: z.string()
        .describe("Absolute path to the project directory for Kimi to analyze"),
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
