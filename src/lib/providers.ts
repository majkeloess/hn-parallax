import type { ProviderId, Settings } from "./types";
import { hasUsableKey, normalizeBaseUrl } from "./settings";
import { parseSse } from "./sse";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models?limit=100";
const GOOGLE_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const LIST_TIMEOUT_MS = 20_000;

export interface CompletionInput {
  system: string;
  user: string;
}

export interface StreamOptions extends CompletionInput {
  settings: Settings;
  signal: AbortSignal;
  onDelta: (text: string) => void;
}

export async function streamCompletion(options: StreamOptions): Promise<void> {
  const model = options.settings.model.trim();
  if (!model) {
    throw new Error("No model is configured. Open HN Parallax settings and choose a model.");
  }
  if (!hasUsableKey(options.settings)) {
    throw new Error("No API key is configured. Open HN Parallax settings and add one.");
  }

  if (options.settings.provider === "openai") {
    await streamOpenAi(options, model);
  } else if (options.settings.provider === "anthropic") {
    await streamAnthropic(options, model);
  } else {
    await streamGoogle(options, model);
  }
}

async function streamOpenAi(options: StreamOptions, model: string): Promise<void> {
  const baseUrl = normalizeBaseUrl(options.settings.baseUrl);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const key = options.settings.apiKey.trim();
  if (key) headers.authorization = `Bearer ${key}`;

  const response = await request(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      stream: true,
      temperature: 0.3,
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: options.user },
      ],
    }),
    signal: options.signal,
  });

  await consume(response, "openai", options.onDelta);
}

async function streamAnthropic(options: StreamOptions, model: string): Promise<void> {
  const key = options.settings.apiKey.trim();
  if (!key) throw new Error("Anthropic requires an API key.");

  const response = await request(ANTHROPIC_MESSAGES_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      temperature: 0.3,
      stream: true,
      system: options.system,
      messages: [{ role: "user", content: options.user }],
    }),
    signal: options.signal,
  });

  await consume(response, "anthropic", options.onDelta);
}

async function streamGoogle(options: StreamOptions, model: string): Promise<void> {
  const key = options.settings.apiKey.trim();
  if (!key) throw new Error("Google Gemini requires an API key.");

  const cleanModel = model.replace(/^models\//, "");
  const url = `${GOOGLE_API_BASE}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`;

  const response = await request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": key,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: options.system }] },
      contents: [{ role: "user", parts: [{ text: options.user }] }],
      generationConfig: { temperature: 0.3, maxOutputTokens: 4096 },
    }),
    signal: options.signal,
  });

  await consume(response, "google", options.onDelta);
}

async function consume(
  response: Response,
  provider: ProviderId,
  onDelta: (text: string) => void,
): Promise<void> {
  if (!response.body) throw new Error("The provider returned an empty response.");
  let received = false;
  for await (const data of parseSse(response.body)) {
    const text = extractDelta(provider, data);
    if (text) {
      received = true;
      onDelta(text);
    }
  }
  if (!received) {
    throw new Error("The provider finished without returning any text. Try a different model or prompt.");
  }
}

export function extractDelta(provider: ProviderId, data: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return "";
  }
  const value = parsed as Record<string, any>;

  if (provider === "openai") {
    if (value?.error) throw providerStreamError(value.error);
    const content = value?.choices?.[0]?.delta?.content;
    return typeof content === "string" ? content : "";
  }

  if (provider === "anthropic") {
    if (value?.type === "error") throw providerStreamError(value?.error);
    if (value?.type === "content_block_delta" && value?.delta?.type === "text_delta") {
      return typeof value.delta.text === "string" ? value.delta.text : "";
    }
    return "";
  }

  if (provider === "google") {
    if (value?.error) throw providerStreamError(value.error);
    const blocked = value?.promptFeedback?.blockReason;
    if (typeof blocked === "string" && blocked) {
      throw new Error(`The provider blocked this response (${blocked}).`);
    }
    const parts = value?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return "";
    return parts
      .map((part: unknown) => {
        const text = (part as { text?: unknown })?.text;
        return typeof text === "string" ? text : "";
      })
      .join("");
  }

  return "";
}

function providerStreamError(error: unknown): Error {
  const message = (error as { message?: unknown })?.message;
  return new Error(typeof message === "string" && message ? message : "The provider returned an error.");
}

async function request(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (init.signal?.aborted) {
      const reason = init.signal.reason as { name?: unknown } | undefined;
      if (reason?.name === "TimeoutError") {
        throw new Error("The provider did not respond in time. Try again.");
      }
      throw error;
    }
    throw new Error(
      `Could not reach the provider. Check your network and base URL. ${
        error instanceof Error ? error.message : ""
      }`.trim(),
    );
  }

  if (!response.ok) throw new Error(await providerError(response));
  return response;
}

async function providerError(response: Response): Promise<string> {
  let detail = "";
  try {
    const text = await response.text();
    try {
      const json = JSON.parse(text) as { error?: { message?: string }; message?: string };
      detail = json.error?.message ?? json.message ?? "";
    } catch {
      detail = text;
    }
  } catch {
    // Ignore a body that cannot be read.
  }

  detail = detail.replace(/\s+/g, " ").trim().slice(0, 400);
  const status = response.status;
  const hint =
    status === 401 || status === 403
      ? " Check the API key and that it can access this model."
      : status === 404
        ? " Check the model name and base URL."
        : status === 429
          ? " The provider is rate-limiting requests; try again shortly."
          : status >= 500
            ? " The provider had a server error; try again."
            : "";

  return `Provider error ${status}${detail ? `: ${detail}` : ""}${hint}`;
}

export async function listModels(settings: Settings): Promise<string[]> {
  if (settings.provider === "openai") return listOpenAiModels(settings);
  if (settings.provider === "anthropic") return listAnthropicModels(settings);
  return listGoogleModels(settings);
}

async function listOpenAiModels(settings: Settings): Promise<string[]> {
  const baseUrl = normalizeBaseUrl(settings.baseUrl);
  const headers: Record<string, string> = {};
  const key = settings.apiKey.trim();
  if (key) headers.authorization = `Bearer ${key}`;

  const response = await request(`${baseUrl}/models`, {
    headers,
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  const json = (await response.json()) as { data?: Array<{ id?: unknown }> };
  return (json.data ?? [])
    .map((model) => model.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0)
    .sort((a, b) => a.localeCompare(b));
}

async function listAnthropicModels(settings: Settings): Promise<string[]> {
  const key = settings.apiKey.trim();
  if (!key) throw new Error("Add an Anthropic API key first.");

  const response = await request(ANTHROPIC_MODELS_URL, {
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  const json = (await response.json()) as { data?: Array<{ id?: unknown }> };
  return (json.data ?? [])
    .map((model) => model.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0)
    .sort((a, b) => a.localeCompare(b));
}

async function listGoogleModels(settings: Settings): Promise<string[]> {
  const key = settings.apiKey.trim();
  if (!key) throw new Error("Add a Google AI API key first.");

  const response = await request(`${GOOGLE_API_BASE}/models?pageSize=1000`, {
    headers: { "x-goog-api-key": key },
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  const json = (await response.json()) as {
    models?: Array<{ name?: unknown; supportedGenerationMethods?: unknown }>;
  };
  return (json.models ?? [])
    .filter((model) => {
      const methods = model.supportedGenerationMethods;
      return !Array.isArray(methods) || methods.includes("generateContent");
    })
    .map((model) => (typeof model.name === "string" ? model.name.replace(/^models\//, "") : ""))
    .filter((name) => name.length > 0)
    .sort((a, b) => a.localeCompare(b));
}
