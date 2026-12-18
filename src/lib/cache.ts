import type { Settings } from "./types";

const CACHE_PREFIX = "digest:v2:";
const LEGACY_CACHE_PREFIXES = ["digest:v1:"];
const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export interface CachedDigest {
  article: string | null;
  articleNotice: string | null;
  discussion: string;
  createdAt: number;
  provider: string;
  model: string;
  language: string;
}

export function digestCacheKey(storyId: string, settings: Pick<Settings, "provider" | "model">, language: string): string {
  return `${CACHE_PREFIX}${storyId}:${settings.provider}:${settings.model.trim()}:${language.trim().toLowerCase()}`;
}

export async function readDigest(key: string, now = Date.now()): Promise<CachedDigest | null> {
  const stored = await chrome.storage.local.get(key);
  const value = stored[key] as CachedDigest | undefined;
  if (!value || typeof value.discussion !== "string" || !value.discussion.trim()) return null;
  if (typeof value.createdAt !== "number") return null;

  const article = typeof value.article === "string" && value.article.trim() ? value.article : null;
  const articleNotice =
    typeof value.articleNotice === "string" && value.articleNotice.trim() ? value.articleNotice : null;
  if (!article && !articleNotice) return null;

  if (now - value.createdAt > CACHE_TTL_MS) {
    await chrome.storage.local.remove(key);
    return null;
  }

  return { ...value, article, articleNotice };
}

export async function writeDigest(key: string, digest: CachedDigest): Promise<void> {
  await chrome.storage.local.set({ [key]: digest });
}

export async function clearDigests(): Promise<number> {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter(
    (key) => key.startsWith(CACHE_PREFIX) || LEGACY_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix)),
  );
  if (keys.length > 0) await chrome.storage.local.remove(keys);
  return keys.length;
}

export async function countDigests(): Promise<number> {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all).filter((key) => key.startsWith(CACHE_PREFIX)).length;
}
