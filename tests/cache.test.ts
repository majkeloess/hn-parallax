import { afterEach, describe, expect, it, vi } from "vitest";
import { readDigest, type CachedDigest } from "../src/lib/cache";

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
