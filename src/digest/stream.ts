import type { GenerateRequest, PortClientMessage, PortServerMessage } from "../lib/protocol";

export function streamOverPort(
  request: GenerateRequest,
  signal: AbortSignal,
  onDelta: (text: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: "generate" });
    } catch (error) {
      reject(
        error instanceof Error ? error : new Error("Could not connect to the extension background."),
      );
      return;
    }

    let settled = false;

    function cleanup(): void {
      signal.removeEventListener("abort", handleAbort);
    }

    function fail(error: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    }

    function succeed(): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    }

    function handleAbort(): void {
      fail(abortError());
      try {
        port.postMessage({ type: "abort" } satisfies PortClientMessage);
      } catch {
        // The port is already closed.
      }
      try {
        port.disconnect();
      } catch {
        // The port is already disconnected.
      }
    }

    signal.addEventListener("abort", handleAbort, { once: true });

    port.onMessage.addListener((message: PortServerMessage) => {
      if (settled || !message) return;
      if (message.type === "delta" && typeof message.text === "string") {
        if (message.text) onDelta(message.text);
      } else if (message.type === "done") {
        succeed();
        try {
          port.disconnect();
        } catch {
          // Already disconnected.
        }
      } else if (message.type === "error") {
        fail(new Error(message.message || "Generation failed."));
        try {
          port.disconnect();
        } catch {
          // Already disconnected.
        }
      }
    });

    port.onDisconnect.addListener(() => {
      const lastError = chrome.runtime.lastError;
      fail(
        new Error(
          lastError?.message
            ? `The background worker disconnected: ${lastError.message}`
            : "The background worker disconnected before finishing.",
        ),
      );
    });

    try {
      port.postMessage({ type: "start", request } satisfies PortClientMessage);
    } catch (error) {
      fail(error instanceof Error ? error : new Error("Could not start generation."));
    }
  });
}

function abortError(): Error {
  const error = new Error("Stopped.");
  error.name = "AbortError";
  return error;
}
