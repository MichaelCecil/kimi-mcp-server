# CLAUDE.md — Developer Notes

This file is for Claude Code (and human developers) working on the kimi-mcp-server codebase. It documents non-obvious design decisions, historical bugs, and development conventions.

## Project Purpose

An MCP bridge that lets Claude consult Kimi (another AI) in a structured **challenge loop**: Claude leads with a proposal, Kimi challenges it as a skeptic, Claude adjudicates. Claude is always the final arbiter — Kimi's role is to find flaws, not to replace Claude's judgment.

## Architecture at a Glance

```
Claude Code ─(MCP/stdio)─> server.ts ─(spawn)─> Kimi CLI
                              │
                ┌─────────────┼─────────────┐
                │             │             │
           server.ts    kimi-client.ts  prompt-builder.ts
           (MCP tool)   (subprocess)    (role templates)
                              │
                      response-parser.ts
                      (stream-json parsing)
```

## Challenge-Loop Protocol (Core Invariant)

Defined in `server.ts` instructions (AUTO_TRIGGER_INSTRUCTIONS). Key rules:

- **Minimum 2 rounds** — Round 2 is mandatory unless Round 1 had zero rejected points
- **Maximum 3 rounds** — Hard ceiling, no exceptions
- **Early stop after Round 2** — Only if Kimi raises no new arguments
- **Claude is the final arbiter** — Kimi doesn't need to agree

When modifying `AUTO_TRIGGER_INSTRUCTIONS` or `MANUAL_ONLY_INSTRUCTIONS`, keep these rules consistent between the two.

## Critical Invariants (Don't Break These)

1. **Read-only enforcement is 3-layered:**
   - `config/readonly-consultant.yaml` — only exposes ReadFile/Glob/Grep/SearchWeb/FetchURL
   - `config/system-prompt.md` — explicit security rules with sensitive file blocklist
   - `config/empty-mcp.json` — empty MCP config prevents Kimi from discovering other tools

2. **Prompt is sent via stdin, never via `--prompt` flag** — prevents process list exposure of potentially sensitive context.

3. **`parse_ok=false` must never silently lose data** — if JSON parsing fails, `raw_response_preview` and `schema_error` must be populated so the caller can extract value.

4. **Language matching is prompt-level** — `LANGUAGE_INSTRUCTION` in `prompt-builder.ts` and the Language section in `config/system-prompt.md` work together. When modifying either, update both.

## Historical Bugs (Regression Tests Exist)

1. **Greedy regex bug** (commit 740d22c) — `extractJson` used `/\{[\s\S]*\}/` which over-captured when Kimi output example JSON blocks before the real response. Fixed with `extractTopLevelBraceBlocks` (brace-depth counting).

2. **Quote-in-preamble bug** (commit 19cea72) — The brace-depth parser entered string state at depth 0 when it saw quotes in preamble text, then couldn't exit, causing all subsequent braces to be skipped. Fixed by only tracking string state when `depth > 0`.

Both regressions are covered in `tests/response-parser.test.ts`. **Do not remove these test cases.**

## Development Workflow

```bash
npm install          # install deps (includes vitest)
npm run build        # TypeScript compile to dist/
npm test             # run vitest tests
npx tsc --noEmit     # type-check without build
```

After changing `src/**`, always run `npm run build` before testing via Claude Code — the MCP server loads from `dist/server.js`.

After rebuilding, reconnect the MCP in Claude Code with `/mcp`.

## Testing Philosophy

- **Focus on the parser** — `response-parser.ts` is where bugs hide. Test end-to-end through `parseStreamJson` + `buildConsultResult` to catch integration issues.
- **Don't test Kimi's output format** — we can't control what Kimi returns. Test our handling of various plausible outputs.
- **Keep regression tests for historical bugs** — every past bug should have a test that catches its reproduction.

## Debug Mode

Set `KIMI_BRIDGE_DEBUG=1` to get stderr output showing:
- Server startup config (tool/auto flags)
- Kimi exit code, stdout/stderr lengths
- Full raw response (for parsing debugging)

## Common Pitfalls

- **Don't add new env vars without updating both READMEs and this file.**
- **Don't touch `extractTopLevelBraceBlocks` without running tests** — the string-state tracking is subtle.
- **Don't weaken the security blocklist in `system-prompt.md`** — this is the only defense against Kimi reading sensitive files.
- **Don't paraphrase Kimi's response when displaying to users** — the challenge loop protocol requires verbatim display. This is enforced by `AUTO_TRIGGER_INSTRUCTIONS` Step 3.

## Things Intentionally NOT Done

- **No CI/CD** — personal project, local testing is sufficient
- **No Prettier/ESLint** — small codebase, style is consistent
- **No MCP Resources/Prompts/Tasks** — would add complexity without clear benefit
- **No MCP progress notifications** — Claude Code client support is uncertain (see GitHub issue #4157)
- **No content-based secret scanning** — out of scope; users are expected to trust their `working_directory`
