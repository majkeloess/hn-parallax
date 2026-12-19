import { ProviderError } from "./providers";

export const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 2000;
const MAX_DELAY_MS = 20_000;

export interface RetryInfo {
  attempt: number;
  delayMs: number;
  reason: string;
}

/**
 * Runs `task` again after transient provider failures, but only while it has
 * not produced output yet: a stream that already showed text is not restarted
 * behind the reader's back.
 */
export async function retryTransient(
  task: (markOutput: () => void) => Promise<void>,
  options: {
    signal: AbortSignal;
    onRetry: (info: RetryInfo) => void;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  },
): Promise<void> {
  const sleep = options.sleep ?? abortableSleep;
  for (let attempt = 1; ; attempt++) {
    let hadOutput = false;
    try {
      await task(() => {
        hadOutput = true;
      });
      return;
    } catch (error) {
      const retryable =
        error instanceof ProviderError &&
        error.transient &&
        !hadOutput &&
        attempt < MAX_ATTEMPTS &&
        !options.signal.aborted;
      if (!retryable) throw error;

      const delayMs = Math.min(error.retryAfterMs ?? BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS);
      options.onRetry({ attempt, delayMs, reason: error.message });
      await sleep(delayMs, options.signal);
    }
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", onAbort, { once: true });
    function done(): void {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }
    function onAbort(): void {
      clearTimeout(timer);
      reject(signal.reason);
    }
  });
}
