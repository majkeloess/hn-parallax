import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isDigestCacheKeyForStory,
  listDigests,
  readDigest,
  removeDigest,
  type CachedDigest,
} from "../src/lib/cache";

const NOW = 1_800_000_000_000;

function stubStored(
  value: unknown,
  remove: (keys: string) => Promise<void> = async () => undefined,
): void {
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: value }),
        remove,
      },
    },
  });
}

function stubAll(
  entries: Record<string, unknown>,
  remove: (keys: string | string[]) => Promise<void> = async () => undefined,
): void {
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string | null) =>
          key === null ? { ...entries } : key in entries ? { [key]: entries[key] } : {},
        remove,
      },
    },
  });
}

function digest(overrides: Partial<CachedDigest> = {}): CachedDigest {
  return {
    article: "What the article says.",
    articleNotice: null,
    discussion: "What commenters think.",
    createdAt: NOW - 60_000,
    provider: "openai",
    model: "gpt-4.1-mini",
    language: "English",
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readDigest", () => {
  it("returns a complete cached digest", async () => {
    stubStored(digest());
    expect(await readDigest("key", NOW)).toEqual(digest());
  });

  it("accepts a digest whose article was unavailable but has a notice", async () => {
    const cached = digest({ article: null, articleNotice: "HTTP 403." });
    stubStored(cached);
    expect(await readDigest("key", NOW)).toEqual(cached);
  });

  it("rejects legacy or incomplete entries", async () => {
    stubStored({ markdown: "old single digest", createdAt: NOW });
    expect(await readDigest("key", NOW)).toBeNull();

    stubStored(digest({ article: null, articleNotice: null }));
    expect(await readDigest("key", NOW)).toBeNull();

    stubStored(digest({ discussion: "  " }));
    expect(await readDigest("key", NOW)).toBeNull();
  });

  it("removes and ignores expired entries", async () => {
    const remove = vi.fn(async () => undefined);
    stubStored(digest({ createdAt: NOW - 15 * 24 * 60 * 60 * 1000 }), remove);
    expect(await readDigest("key", NOW)).toBeNull();
    expect(remove).toHaveBeenCalledWith("key");
  });
});

describe("isDigestCacheKeyForStory", () => {
  it("accepts only v2 keys for the exact story id", () => {
    expect(isDigestCacheKeyForStory("digest:v2:8863:openai:gpt-4o-mini:english", "8863")).toBe(true);
    expect(isDigestCacheKeyForStory("digest:v2:88631:openai:gpt-4o-mini:english", "8863")).toBe(false);
    expect(isDigestCacheKeyForStory("digest:v2:8863:openai:gpt-4o-mini:english", "886")).toBe(false);
    expect(isDigestCacheKeyForStory("digest:v1:8863", "8863")).toBe(false);
    expect(isDigestCacheKeyForStory("story:8863", "8863")).toBe(false);
    expect(isDigestCacheKeyForStory("digest:v2:abc:openai:gpt:english", "abc")).toBe(false);
  });
});

describe("listDigests", () => {
  it("summarizes valid digests newest first and falls back to the key story id", async () => {
    stubAll({
      "digest:v2:100:openai:gpt-4.1:english": digest({
        createdAt: NOW - 10_000,
        model: "gpt-4.1",
        title: "Newer story",
      }),
      "digest:v2:200:openai:gpt-4.1-mini:polish": digest({
        createdAt: NOW - 5 * 60_000,
        provider: "anthropic",
        model: "claude-sonnet-4",
        language: "Polish",
      }),
      "digest:v1:old": { markdown: "old" },
    });

    expect(await listDigests(NOW)).toEqual([
      {
        key: "digest:v2:100:openai:gpt-4.1:english",
        storyId: "100",
        title: "Newer story",
        createdAt: NOW - 10_000,
        provider: "openai",
        model: "gpt-4.1",
        language: "English",
      },
      {
        key: "digest:v2:200:openai:gpt-4.1-mini:polish",
        storyId: "200",
        title: null,
        createdAt: NOW - 5 * 60_000,
        provider: "anthropic",
        model: "claude-sonnet-4",
        language: "Polish",
      },
    ]);
  });

  it("skips expired and incomplete entries", async () => {
    stubAll({
      "digest:v2:300:openai:gpt-4.1-mini:english": digest({
        createdAt: NOW - 15 * 24 * 60 * 60 * 1000,
      }),
      "digest:v2:400:openai:gpt-4.1-mini:english": { discussion: "  ", createdAt: NOW },
      "digest:v2:500:openai:gpt-4.1-mini:english": digest({ article: null, articleNotice: null }),
      "digest:v2:600:openai:gpt-4.1-mini:english": digest({
        storyId: "600",
        title: "With stored id",
      }),
    });

    expect(await listDigests(NOW)).toEqual([
      {
        key: "digest:v2:600:openai:gpt-4.1-mini:english",
        storyId: "600",
        title: "With stored id",
        createdAt: NOW - 60_000,
        provider: "openai",
        model: "gpt-4.1-mini",
        language: "English",
      },
    ]);
  });

  it("removes one cached digest by key", async () => {
    const remove = vi.fn(async () => undefined);
    stubAll({}, remove);
    await removeDigest("digest:v2:100:openai:gpt-4.1:english");
    expect(remove).toHaveBeenCalledWith("digest:v2:100:openai:gpt-4.1:english");
  });
});
