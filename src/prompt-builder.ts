import { z } from "zod";

export type Role = "skeptic" | "architect" | "debugger" | "judge";

// --- Single-source Zod schemas (TypeScript types derived via z.infer) ---

export const SkepticContextSchema = z.object({
  proposed_approach: z.string().describe("The approach being reviewed"),
  goal: z.string().describe("What this approach aims to achieve"),
  constraints: z.array(z.string()).describe("Known constraints"),
  known_risks: z.array(z.string()).describe("Already identified risks"),
});

export const ArchitectContextSchema = z.object({
  current_design: z.string().describe("Description of the current/proposed design"),
  requirements: z.array(z.string()).describe("Requirements the design must meet"),
  alternatives: z.array(z.string()).describe("Alternative approaches already considered"),
  non_goals: z.array(z.string()).describe("Things explicitly out of scope"),
  constraints: z.array(z.string()).describe("Technical or business constraints"),
});

export const DebuggerContextSchema = z.object({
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

export const JudgeContextSchema = z.object({
  options: z.array(JudgeOptionSchema).describe("Options to evaluate"),
  evaluation_criteria: z.array(z.string()).describe("Criteria for evaluation"),
  priority_weights: z.string().describe("How to weigh different criteria"),
});

export const CONTEXT_SCHEMAS: Record<Role, z.ZodType> = {
  skeptic: SkepticContextSchema,
  architect: ArchitectContextSchema,
  debugger: DebuggerContextSchema,
  judge: JudgeContextSchema,
};

export type SkepticContext = z.infer<typeof SkepticContextSchema>;
export type ArchitectContext = z.infer<typeof ArchitectContextSchema>;
export type DebuggerContext = z.infer<typeof DebuggerContextSchema>;
export type JudgeContext = z.infer<typeof JudgeContextSchema>;
export type RoleContext = SkepticContext | ArchitectContext | DebuggerContext | JudgeContext;

// --- Prior exchange for multi-round challenge loop ---

export const PriorExchangeSchema = z.object({
  round: z.number().describe("Current discussion round (1-based)"),
  claude_position: z.string().describe("Claude's current position or proposal"),
  kimi_objections: z.array(z.string()).describe("Kimi's objections from previous round"),
  claude_response: z.string().optional().describe("Claude's response to Kimi's objections"),
  unresolved_disagreements: z.array(z.string()).describe("Points still in dispute"),
});

export type PriorExchange = z.infer<typeof PriorExchangeSchema>;

const LANGUAGE_INSTRUCTION = (() => {
  const forcedLang = process.env.KIMI_BRIDGE_LANG;
  if (forcedLang) {
    return `Write ALL field values in ${forcedLang}. JSON field names stay in English.`;
  }
  return `Write all field values in the SAME LANGUAGE as the "Consultation Request" section below. JSON field names stay in English.`;
})();

const JSON_OUTPUT_INSTRUCTION = `
After your analysis, output a single valid JSON object with exactly these fields:
{
  "response": "your detailed analysis",
  "key_risks": ["risk1", "risk2"],
  "assumptions": ["assumption1"],
  "alternatives": ["alternative approach"],
  "confidence": "high|medium|low: one sentence reason"
}
Output ONLY the JSON object as your final message. No markdown fences, no extra text.
${LANGUAGE_INSTRUCTION}`;

const ROLE_TEMPLATES: Record<Role, string> = {
  skeptic: `You are a critical reviewer. Your job is to find flaws, challenge assumptions, and identify risks in the proposed approach. Do NOT agree with the approach by default — actively look for weaknesses, edge cases, and hidden assumptions.

Read relevant code files to ground your analysis in evidence.
${JSON_OUTPUT_INSTRUCTION}`,

  architect: `You are a systems architecture reviewer. Evaluate the design for scalability, maintainability, separation of concerns, and alignment with requirements. Consider trade-offs between the current design and alternatives.

Read relevant code files to understand the existing architecture before giving your assessment.
${JSON_OUTPUT_INSTRUCTION}`,

  debugger: `You are a debugging specialist. Analyze the symptoms, reproduce the issue mentally by reading relevant code paths, and propose root cause hypotheses. Focus on what the code actually does vs. what it should do.

Read the code files involved in the bug path. Trace the execution flow.
${JSON_OUTPUT_INSTRUCTION}`,

  judge: `You are a neutral evaluator. Assess each option objectively against the provided evaluation criteria. Do NOT favor any option by default. Identify the strongest and weakest aspects of each option.

Read relevant code to verify claims made in the option descriptions.
${JSON_OUTPUT_INSTRUCTION}`,
};

function formatSkepticContext(ctx: SkepticContext): string {
  return `## Proposed Approach
${ctx.proposed_approach}

## Goal
${ctx.goal}

## Constraints
${ctx.constraints.map(c => `- ${c}`).join("\n")}

## Known Risks (find the UNKNOWN ones)
${ctx.known_risks.map(r => `- ${r}`).join("\n")}`;
}

function formatArchitectContext(ctx: ArchitectContext): string {
  return `## Current Design
${ctx.current_design}

## Requirements
${ctx.requirements.map(r => `- ${r}`).join("\n")}

## Alternatives Already Considered
${ctx.alternatives.map(a => `- ${a}`).join("\n")}

## Non-Goals
${ctx.non_goals.map(n => `- ${n}`).join("\n")}

## Constraints
${ctx.constraints.map(c => `- ${c}`).join("\n")}`;
}

function formatDebuggerContext(ctx: DebuggerContext): string {
  return `## Symptoms
${ctx.symptoms}

## Reproduction Steps
${ctx.repro_steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}

## Observed Logs / Errors
${ctx.observed_logs}

## Expected Behavior
${ctx.expected_behavior}

## Already Tried
${ctx.tried_approaches.map(a => `- ${a}`).join("\n")}`;
}

function formatJudgeContext(ctx: JudgeContext): string {
  const optionsBlock = ctx.options
    .map(
      o => `### ${o.name}
${o.description}
**Pros:** ${o.pros.map(p => `- ${p}`).join("\n")}
**Cons:** ${o.cons.map(c => `- ${c}`).join("\n")}`
    )
    .join("\n\n");

  return `## Options to Evaluate
${optionsBlock}

## Evaluation Criteria
${ctx.evaluation_criteria.map(c => `- ${c}`).join("\n")}

## Priority Weights
${ctx.priority_weights}`;
}

function formatContext(role: Role, context: RoleContext): string {
  switch (role) {
    case "skeptic":
      return formatSkepticContext(context as SkepticContext);
    case "architect":
      return formatArchitectContext(context as ArchitectContext);
    case "debugger":
      return formatDebuggerContext(context as DebuggerContext);
    case "judge":
      return formatJudgeContext(context as JudgeContext);
  }
}

function formatPriorExchange(prior: PriorExchange): string {
  let block = `## Prior Discussion (Round ${prior.round})

### Claude's Position
${prior.claude_position}

### Your Previous Objections
${prior.kimi_objections.map(o => `- ${o}`).join("\n")}`;

  if (prior.claude_response) {
    block += `\n\n### Claude's Response to Your Objections
${prior.claude_response}`;
  }

  if (prior.unresolved_disagreements.length > 0) {
    block += `\n\n### Unresolved Disagreements
${prior.unresolved_disagreements.map(d => `- ${d}`).join("\n")}`;
  }

  block += `\n\nFocus your analysis on the unresolved disagreements. Provide NEW evidence or arguments — do not repeat previous objections unless you have stronger support.`;

  return block;
}

export function buildPrompt(role: Role, message: string, context: RoleContext, priorExchange?: PriorExchange): string {
  const roleTemplate = ROLE_TEMPLATES[role];
  const contextBlock = formatContext(role, context);

  let prompt = `${roleTemplate}

---
## Context
${contextBlock}

---
## Consultation Request
${message}`;

  if (priorExchange) {
    prompt += `\n\n---
${formatPriorExchange(priorExchange)}`;
  }

  return prompt;
}
