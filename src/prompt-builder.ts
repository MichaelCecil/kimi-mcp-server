export type Role = "skeptic" | "architect" | "debugger" | "judge";

export interface SkepticContext {
  proposed_approach: string;
  goal: string;
  constraints: string[];
  known_risks: string[];
}

export interface ArchitectContext {
  current_design: string;
  requirements: string[];
  alternatives: string[];
  non_goals: string[];
  constraints: string[];
}

export interface DebuggerContext {
  symptoms: string;
  repro_steps: string[];
  observed_logs: string;
  expected_behavior: string;
  tried_approaches: string[];
}

export interface JudgeOptionEntry {
  name: string;
  description: string;
  pros: string[];
  cons: string[];
}

export interface JudgeContext {
  options: JudgeOptionEntry[];
  evaluation_criteria: string[];
  priority_weights: string;
}

export type RoleContext = SkepticContext | ArchitectContext | DebuggerContext | JudgeContext;

const JSON_OUTPUT_INSTRUCTION = `
After your analysis, output a single valid JSON object with exactly these fields:
{
  "response": "your detailed analysis",
  "key_risks": ["risk1", "risk2"],
  "assumptions": ["assumption1"],
  "alternatives": ["alternative approach"],
  "confidence": "high|medium|low: one sentence reason"
}
Output ONLY the JSON object as your final message. No markdown fences, no extra text.`;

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

const CONTEXT_FORMATTERS: Record<Role, (ctx: any) => string> = {
  skeptic: formatSkepticContext,
  architect: formatArchitectContext,
  debugger: formatDebuggerContext,
  judge: formatJudgeContext,
};

export function buildPrompt(role: Role, message: string, context: RoleContext): string {
  const roleTemplate = ROLE_TEMPLATES[role];
  const contextBlock = CONTEXT_FORMATTERS[role](context);

  return `${roleTemplate}

---
## Context
${contextBlock}

---
## Consultation Request
${message}`;
}
