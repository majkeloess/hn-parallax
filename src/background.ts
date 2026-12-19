import { errorMessage } from "./lib/errors";
import type {
  PortClientMessage,
  PortServerMessage,
  RuntimeRequest,
  RuntimeResponse,
} from "./lib/protocol";
import { listModels, streamCompletion } from "./lib/providers";
import { retryTransient } from "./lib/retry";
import { isExtensionPageSender, isOpenDigestSender } from "./lib/sender";
import { getSettings, isValidBaseUrl, mergeSettings } from "./lib/settings";

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") void chrome.runtime.openOptionsPage();
});

chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((message: RuntimeRequest, sender, sendResponse) => {
  handleMessage(message, sender).then(
    (data) => sendResponse({ ok: true, data } satisfies RuntimeResponse),
    (error: unknown) => sendResponse({ ok: false, error: errorMessage(error) } satisfies RuntimeResponse),
  );
  return true;
});

async function handleMessage(
  message: RuntimeRequest,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  const extensionOriginUrl = chrome.runtime.getURL("");
  switch (message?.type) {
    case "list-models": {
      if (!isExtensionPageSender(sender, chrome.runtime.id, extensionOriginUrl)) {
        throw new Error("Unauthorized request.");
      }
      const settings = mergeSettings(message.settings);
      if (settings.provider === "openai" && !isValidBaseUrl(settings.baseUrl)) {
        throw new Error("Invalid provider base URL.");
      }
      return { models: await listModels(settings) };
    }
    case "open-digest":
      if (!isOpenDigestSender(sender, chrome.runtime.id, extensionOriginUrl)) {
        throw new Error("Unauthorized request.");
      }
      if (typeof message.id !== "string" || !/^\d+$/.test(message.id)) {
        throw new Error("Invalid story id.");
      }
      await chrome.tabs.create({ url: chrome.runtime.getURL(`digest.html?id=${message.id}`) });
      return null;
    default:
      throw new Error("Unknown request.");
  }
}

// One port per section stream. The page stops a stream by disconnecting its port.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "generate") return;
  if (!isExtensionPageSender(port.sender, chrome.runtime.id, chrome.runtime.getURL(""))) {
    port.disconnect();
    return;
  }
  const controller = new AbortController();
  let started = false;

  const post = (message: PortServerMessage): void => {
    try {
      port.postMessage(message);
    } catch {
      // The page closed the port.
    }
  };

  port.onDisconnect.addListener(() => controller.abort());
  port.onMessage.addListener((message: PortClientMessage) => {
    if (message?.type !== "start" || started) return;
    started = true;

    const { request } = message;
    if (typeof request?.system !== "string" || typeof request.user !== "string") {
      post({ type: "error", message: "Invalid generation request." });
      return;
    }

    void (async () => {
      try {
        const settings = await getSettings();
        await retryTransient(
          (markOutput) =>
            streamCompletion({
              settings,
              system: request.system,
              user: request.user,
              signal: controller.signal,
              onDelta: (text) => {
                markOutput();
                post({ type: "delta", text });
              },
            }),
          {
            signal: controller.signal,
            onRetry: (info) => post({ type: "retrying", ...info }),
          },
        );
        post({ type: "done" });
      } catch (error) {
        post({ type: "error", message: controller.signal.aborted ? "Stopped." : errorMessage(error) });
      }
    })();
  });
});
