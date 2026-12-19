import { describe, expect, it } from "vitest";
import { ProviderError } from "../src/lib/providers";
import { MAX_ATTEMPTS, retryTransient } from "../src/lib/retry";

const noSleep = async (): Promise<void> => undefined;

describe("retryTransient", () => {
  it("retries transient errors before any output is emitted", async () => {
    let calls = 0;
    const retries: number[] = [];

    await retryTransient(
      async (markOutput) => {
        calls++;
        if (calls < 3) throw new ProviderError("rate limited", true, 500);
        markOutput();
      },
      {
        signal: new AbortController().signal,
        onRetry: (info) => retries.push(info.attempt),
        sleep: noSleep,
      },
    );

    expect(calls).toBe(3);
    expect(retries).toEqual([1, 2]);
  });

  it("does not retry non-transient errors", async () => {
    let calls = 0;
    await expect(
      retryTransient(
        async () => {
          calls++;
          throw new ProviderError("bad api key", false);
        },
        {
          signal: new AbortController().signal,
          onRetry: () => undefined,
          sleep: noSleep,
        },
      ),
    ).rejects.toThrow("bad api key");
    expect(calls).toBe(1);
  });

  it("does not retry after output has already started", async () => {
    let calls = 0;
    await expect(
      retryTransient(
        async (markOutput) => {
          calls++;
          markOutput();
          throw new ProviderError("dropped mid-stream", true);
        },
        {
          signal: new AbortController().signal,
          onRetry: () => undefined,
          sleep: noSleep,
        },
      ),
    ).rejects.toThrow("dropped mid-stream");
    expect(calls).toBe(1);
  });

  it("stops after MAX_ATTEMPTS", async () => {
    let calls = 0;
    await expect(
      retryTransient(
        async () => {
          calls++;
          throw new ProviderError("overloaded", true);
        },
        {
          signal: new AbortController().signal,
          onRetry: () => undefined,
          sleep: noSleep,
        },
      ),
    ).rejects.toThrow("overloaded");
    expect(calls).toBe(MAX_ATTEMPTS);
  });
});
