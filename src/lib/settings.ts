import type { ProviderId, SafeConfig, Settings } from "./types";

export const SETTINGS_KEY = "settings";
export const DEFAULT_BASE_URL = "https://api.openai.com/v1";

export const DEFAULT_SETTINGS: Settings = {
  provider: "openai",
  apiKey: "",
  baseUrl: DEFAULT_BASE_URL,
  model: "",
  language: "English",
};

const PROVIDERS: readonly ProviderId[] = ["openai", "anthropic", "google"];

export function isProvider(value: unknown): value is ProviderId {
  return typeof value === "string" && (PROVIDERS as readonly string[]).includes(value);
}

export function normalizeBaseUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return DEFAULT_BASE_URL;
  const withoutSlash = trimmed.replace(/\/+$/, "");
  try {
    const parsed = new URL(withoutSlash);
    if (parsed.pathname === "" || parsed.pathname === "/") {
      return `${withoutSlash}/v1`;
    }
  } catch {
    // Leave invalid input untouched so validation can report it.
  }
  return withoutSlash;
}

export function isValidBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

export function isCustomOpenAiBase(baseUrl: string): boolean {
  return normalizeBaseUrl(baseUrl) !== DEFAULT_BASE_URL;
}

export function mergeSettings(raw: unknown): Settings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<Settings>;
  return {
    provider: isProvider(value.provider) ? value.provider : DEFAULT_SETTINGS.provider,
    apiKey: typeof value.apiKey === "string" ? value.apiKey : "",
    baseUrl:
      typeof value.baseUrl === "string" && value.baseUrl.trim()
        ? normalizeBaseUrl(value.baseUrl)
        : DEFAULT_SETTINGS.baseUrl,
    model: typeof value.model === "string" ? value.model.trim() : "",
    language:
      typeof value.language === "string" && value.language.trim()
        ? value.language.trim()
        : DEFAULT_SETTINGS.language,
  };
}

export function hasUsableKey(settings: Settings): boolean {
  if (settings.apiKey.trim()) return true;
  // A custom OpenAI-compatible endpoint may be a local server (Ollama, LM Studio)
  // that does not require a key.
  return settings.provider === "openai" && isCustomOpenAiBase(settings.baseUrl);
}

export function isConfigured(settings: Settings): boolean {
  return settings.model.trim().length > 0 && hasUsableKey(settings);
}

export function safeConfig(settings: Settings): SafeConfig {
  return {
    configured: isConfigured(settings),
    hasKey: hasUsableKey(settings),
    provider: settings.provider,
    model: settings.model,
    language: settings.language,
  };
}

export async function getSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return mergeSettings(stored[SETTINGS_KEY]);
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}
