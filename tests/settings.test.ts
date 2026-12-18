import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASE_URL,
  DEFAULT_SETTINGS,
  hasUsableKey,
  isConfigured,
  isValidBaseUrl,
  mergeSettings,
  normalizeBaseUrl,
} from "../src/lib/settings";
import { digestCacheKey } from "../src/lib/cache";

describe("normalizeBaseUrl", () => {
  it("appends /v1 to a bare origin", () => {
    expect(normalizeBaseUrl("https://api.openai.com")).toBe("https://api.openai.com/v1");
    expect(normalizeBaseUrl("https://api.openai.com/")).toBe("https://api.openai.com/v1");
    expect(normalizeBaseUrl("http://localhost:11434")).toBe("http://localhost:11434/v1");
  });

  it("keeps an explicit version path and strips trailing slashes", () => {
    expect(normalizeBaseUrl("https://openrouter.ai/api/v1/")).toBe("https://openrouter.ai/api/v1");
    expect(normalizeBaseUrl(" https://api.openai.com/v1 ")).toBe("https://api.openai.com/v1");
  });

  it("falls back to the default for empty input", () => {
    expect(normalizeBaseUrl("   ")).toBe(DEFAULT_BASE_URL);
  });
});

describe("mergeSettings", () => {
  it("repairs invalid stored data", () => {
    expect(mergeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(mergeSettings({ provider: "unknown", model: "  gpt-4.1-mini ", language: "  " })).toEqual({
      ...DEFAULT_SETTINGS,
      model: "gpt-4.1-mini",
    });
    expect(mergeSettings({ provider: "anthropic", apiKey: 5 })).toEqual({
      ...DEFAULT_SETTINGS,
      provider: "anthropic",
    });
  });

  it("normalizes the base URL", () => {
    expect(mergeSettings({ baseUrl: "https://example.com/" }).baseUrl).toBe("https://example.com/v1");
  });
});

describe("provider requirements", () => {
  it("allows a custom OpenAI-compatible endpoint without a key", () => {
    const local = mergeSettings({
      provider: "openai",
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.2",
    });
    expect(hasUsableKey(local)).toBe(true);
    expect(isConfigured(local)).toBe(true);
  });

  it("requires a key for the default OpenAI endpoint", () => {
    const openai = mergeSettings({ provider: "openai", baseUrl: DEFAULT_BASE_URL, model: "gpt-4.1-mini" });
    expect(hasUsableKey(openai)).toBe(false);
    expect(isConfigured(openai)).toBe(false);
  });

  it("requires keys for Anthropic and Google", () => {
    expect(hasUsableKey(mergeSettings({ provider: "anthropic", baseUrl: "http://localhost:1234/v1" }))).toBe(false);
    expect(hasUsableKey(mergeSettings({ provider: "google" }))).toBe(false);
    expect(isConfigured(mergeSettings({ provider: "anthropic", apiKey: "k", model: "m" }))).toBe(true);
  });
});

describe("isValidBaseUrl", () => {
  it("accepts http(s) URLs and rejects other schemes", () => {
    expect(isValidBaseUrl("https://example.com/v1")).toBe(true);
    expect(isValidBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(isValidBaseUrl("file:///etc/passwd")).toBe(false);
    expect(isValidBaseUrl("not a url")).toBe(false);
  });
});

describe("digestCacheKey", () => {
  it("separates provider, model and language", () => {
    const base = digestCacheKey("42", { provider: "openai", model: "gpt-4.1-mini" }, "Polish");
    expect(base).toBe("digest:v2:42:openai:gpt-4.1-mini:polish");
    expect(digestCacheKey("42", { provider: "openai", model: "gpt-4.1-mini" }, "polish")).toBe(base);
    expect(digestCacheKey("42", { provider: "anthropic", model: "claude" }, "Polish")).not.toBe(base);
  });
});
