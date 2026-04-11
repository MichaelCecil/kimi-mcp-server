import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "child_process";
import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";
import { parseStreamJson, type KimiRawOutput } from "./response-parser.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const KIMI_PATH = process.env.KIMI_PATH || "kimi";
const AGENT_FILE = path.resolve(__dirname, "../config/readonly-consultant.yaml");
const EMPTY_MCP = path.resolve(__dirname, "../config/empty-mcp.json");
const TIMEOUT_MS = 180_000;
const MAX_STDOUT_SIZE = 10 * 1024 * 1024; // 10MB
const SHUTDOWN_GRACE_MS = 5000; // SIGTERM → SIGKILL grace period

// --- Process lifecycle tracking (for graceful shutdown) ---
// Tracks active Kimi child processes so they can be cleaned up when
// the MCP server receives SIGINT/SIGTERM. Without this, Kimi subprocesses
// become orphans when Claude Code exits mid-consultation.
const activeProcesses = new Set<ChildProcess>();
let isShuttingDown = false;

export class KimiRetryableError extends Error {
  readonly retryable = true;
  constructor(message: string) {
    super(message);
    this.name = "KimiRetryableError";
  }
}

/**
 * Check if a process is still running (not yet exited or killed).
 * Safe to call on a ChildProcess in any state.
 */
function isAlive(proc: ChildProcess): boolean {
  return proc.exitCode === null && proc.signalCode === null;
}

/**
 * Gracefully terminate all active Kimi subprocesses.
 * Sends SIGTERM, waits SHUTDOWN_GRACE_MS, then force-kills any survivors.
 * After calling this, no new executeKimi calls will be accepted.
 */
export async function shutdownKimi(timeoutMs = SHUTDOWN_GRACE_MS): Promise<void> {
  isShuttingDown = true;

  if (activeProcesses.size === 0) return;

  // Phase 1: Send SIGTERM to all alive processes
  for (const proc of activeProcesses) {
    if (isAlive(proc)) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // already exited between check and kill — ignore
      }
    }
  }

  // Phase 2: Wait for graceful exit
  await new Promise<void>(resolve => setTimeout(resolve, timeoutMs));

  // Phase 3: Force-kill any survivors
  for (const proc of activeProcesses) {
    if (isAlive(proc)) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already exited — ignore
      }
    }
  }
}

/**
 * Test-only: reset shutdown state. Not for production use.
 */
export function __resetShutdownForTests(): void {
  isShuttingDown = false;
  activeProcesses.clear();
}

function validateSetup(): void {
  if (!fs.existsSync(AGENT_FILE)) {
    throw new Error(`Agent file not found: ${AGENT_FILE}`);
  }
  if (!fs.existsSync(EMPTY_MCP)) {
    throw new Error(`Empty MCP config not found: ${EMPTY_MCP}`);
  }
}

function buildArgs(workingDir: string): string[] {
  return [
    "--print",
    "--output-format", "stream-json",
    "--input-format", "text",
    "--agent-file", AGENT_FILE,
    "--mcp-config-file", EMPTY_MCP,
    "--work-dir", workingDir,
  ];
}

export async function executeKimi(prompt: string, workingDir: string): Promise<KimiRawOutput> {
  validateSetup();

  // Refuse new requests during shutdown — prevents race where a signal
  // handler is running but a new consultation spawns a process that
  // escapes the cleanup loop.
  if (isShuttingDown) {
    throw new Error("Kimi bridge is shutting down; no new consultations accepted.");
  }

  return new Promise((resolve, reject) => {
    const ac = new AbortController();
    const timer = setTimeout(() => {
      ac.abort();
      reject(new Error(`Kimi timed out after ${TIMEOUT_MS / 1000}s`));
    }, TIMEOUT_MS);

    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(KIMI_PATH, buildArgs(workingDir), {
        signal: ac.signal,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      clearTimeout(timer);
      reject(new Error(`Failed to spawn Kimi: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }

    activeProcesses.add(proc);

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
      if (stdout.length > MAX_STDOUT_SIZE) {
        ac.abort();
        reject(new Error(`Kimi stdout exceeded ${MAX_STDOUT_SIZE / 1024 / 1024}MB limit`));
      }
    });
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });

    // Spawn-level errors (binary not found, permission denied)
    proc.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      activeProcesses.delete(proc);
      if (err.code === "ENOENT") {
        reject(new Error(
          `Kimi CLI not found at "${KIMI_PATH}". Install with: uv tool install kimi-cli`
        ));
      } else if (err.code === "EACCES") {
        reject(new Error(
          `Kimi CLI at "${KIMI_PATH}" is not executable. Fix with: chmod +x "${KIMI_PATH}"`
        ));
      } else {
        reject(new Error(`Kimi spawn error: ${err.message}`));
      }
    });

    // Send prompt via stdin (never via --prompt, to avoid process list exposure)
    proc.stdin.write(prompt);
    proc.stdin.end();

    proc.on("close", (code: number | null) => {
      clearTimeout(timer);
      activeProcesses.delete(proc);

      // Debug logging (opt-in via KIMI_BRIDGE_DEBUG=1)
      if (process.env.KIMI_BRIDGE_DEBUG === "1") {
        process.stderr.write(`[kimi-bridge] exit=${code} stdout_len=${stdout.length} stderr_len=${stderr.length}\n`);
        process.stderr.write(`[kimi-bridge] stderr: ${stderr}\n`);
        process.stderr.write(`[kimi-bridge] full response: ${stdout}\n`);
      }

      // Exit code 75 = retryable error (EX_TEMPFAIL)
      if (code === 75) {
        reject(new KimiRetryableError(
          `Kimi exited with code 75 (retryable). stderr: ${stderr.slice(0, 500)}`
        ));
        return;
      }

      // Non-zero exit with no output = hard failure
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(
          `Kimi exited with code ${code}. stderr: ${stderr.slice(0, 500)}`
        ));
        return;
      }

      // No output at all = failure
      if (!stdout.trim()) {
        reject(new Error(`Kimi returned empty response. stderr: ${stderr.slice(0, 500)}`));
        return;
      }

      // Parse stream-json output (even if exit code non-zero, try to extract useful data)
      try {
        resolve(parseStreamJson(stdout));
      } catch (err) {
        reject(new Error(
          `Failed to parse Kimi stream-json output: ${err instanceof Error ? err.message : String(err)}`
        ));
      }
    });
  });
}
