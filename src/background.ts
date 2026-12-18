import { errorMessage } from "./lib/errors";
import { listModels, streamCompletion } from "./lib/providers";
import { getSettings, mergeSettings } from "./lib/settings";
import type {
  PortClientMessage,
  PortServerMessage,
  RuntimeRequest,
  RuntimeResponse,
} from "./lib/protocol";

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") void chrome.runtime.openOptionsPage();
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((message: RuntimeRequest, _sender, sendResponse) => {
  void (async () => {
    try {
      const data = await handleMessage(message);
      sendResponse({ ok: true, data } satisfies RuntimeResponse);
    } catch (error) {
      sendResponse({ ok: false, error: errorMessage(error) } satisfies RuntimeResponse);
    }
  })();
  return true;
});

async function handleMessage(message: RuntimeRequest): Promise<unknown> {
  switch (message?.type) {
    case "list-models": {
      const settings = mergeSettings(message.settings);
      return { models: await listModels(settings) };
    }

    case "open-digest": {
      if (typeof message.id !== "string" || !/^\d+$/.test(message.id)) {
        throw new Error("Invalid story id.");
      }
      await chrome.tabs.create({ url: chrome.runtime.getURL(`digest.html?id=${message.id}`) });
      return null;
    }

    default:
      throw new Error("Unknown request.");
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "generate") return;

  let controller: AbortController | null = null;
  let started = false;

  const post = (message: PortServerMessage): void => {
    try {
      port.postMessage(message);
    } catch {
      // The page closed the connection.
    }
  };

  port.onMessage.addListener((message: PortClientMessage) => {
    if (message?.type === "abort") {
      controller?.abort();
      return;
    }
    if (message?.type !== "start" || started) return;
    started = true;

    const request = message.request;
    if (!request || typeof request.system !== "string" || typeof request.user !== "string") {
      post({ type: "error", message: "Invalid generation request." });
      return;
    }

    const abortController = new AbortController();
    controller = abortController;

    void (async () => {
      try {
        const settings = await getSettings();
        await streamCompletion({
          settings,
          system: request.system,
          user: request.user,
          signal: abortController.signal,
          onDelta: (text) => post({ type: "delta", text }),
        });
        post({ type: "done" });
      } catch (error) {
        if (abortController.signal.aborted) {
          post({ type: "error", message: "Stopped." });
        } else {
          post({ type: "error", message: errorMessage(error) });
        }
      }
    })();
  });

  port.onDisconnect.addListener(() => {
    controller?.abort();
  });
});
