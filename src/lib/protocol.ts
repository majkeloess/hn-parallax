import type { Settings } from "./types";

export type RuntimeRequest =
  | { type: "list-models"; settings: Settings }
  | { type: "open-digest"; id: string };

export interface RuntimeResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface GenerateRequest {
  system: string;
  user: string;
}

export type PortClientMessage = { type: "start"; request: GenerateRequest };

export type PortServerMessage =
  | { type: "delta"; text: string }
  | { type: "retrying"; attempt: number; delayMs: number; reason: string }
  | { type: "done" }
  | { type: "error"; message: string };

export async function sendRuntimeMessage<T>(message: RuntimeRequest): Promise<T> {
  let response: RuntimeResponse<T> | undefined;
  try {
    response = (await chrome.runtime.sendMessage(message)) as RuntimeResponse<T> | undefined;
  } catch (error) {
    if (error instanceof Error && /context invalidated|receiving end does not exist/i.test(error.message)) {
      throw new Error("HN Parallax was reloaded. Refresh the page and try again.");
    }
    throw error;
  }
  if (!response) {
    throw new Error("The extension background did not respond. Reload the extension and try again.");
  }
  if (!response.ok) throw new Error(response.error ?? "The request failed.");
  return response.data as T;
}
