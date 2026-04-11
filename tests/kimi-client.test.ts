import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { executeKimi, shutdownKimi, __resetShutdownForTests } from "../src/kimi-client.js";

describe("shutdownKimi", () => {
  beforeEach(() => {
    __resetShutdownForTests();
  });

  afterEach(() => {
    __resetShutdownForTests();
  });

  it("returns immediately when no active processes", async () => {
    const start = Date.now();
    await shutdownKimi(100);
    const elapsed = Date.now() - start;
    // Should return before the grace period since there's nothing to kill
    expect(elapsed).toBeLessThan(50);
  });

  it("sets isShuttingDown flag, blocking new executeKimi calls", async () => {
    await shutdownKimi(0);
    // After shutdown, any new consultation must be refused
    await expect(
      executeKimi("test prompt", "/tmp")
    ).rejects.toThrow(/shutting down/i);
  });

  it("allows new executeKimi after reset", async () => {
    await shutdownKimi(0);
    __resetShutdownForTests();
    // After reset, isShuttingDown is false again.
    // executeKimi will fail for a different reason (no valid path / no kimi binary),
    // but NOT with "shutting down".
    try {
      await executeKimi("test", "/nonexistent-absolute-path");
    } catch (err) {
      expect((err as Error).message).not.toMatch(/shutting down/i);
    }
  });
});
