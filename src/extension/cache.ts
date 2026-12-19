import { z } from 'zod'
import type { Settings } from './settings.ts'

const CACHE_PREFIX = 'digest:v2:'
const LEGACY_CACHE_PREFIXES = ['digest:v1:']
const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000

const storedDigestSchema = z.object({
	article: z.string().nullable().optional(),
	articleNotice: z.string().nullable().optional(),
	discussion: z.string(),
	createdAt: z.number(),
	provider: z.string().optional(),
	model: z.string().optional(),
	language: z.string().optional(),
	storyId: z.string().optional(),
	title: z.string().optional(),
})

export type CachedDigest = {
	article: string | null
	articleNotice: string | null
	discussion: string
	createdAt: number
	provider: string
	model: string
	language: string
	storyId?: string
	title?: string
}

export type CachedDigestSummary = {
	key: string
	storyId: string
	title: string | null
	createdAt: number
	provider: string
	model: string
	language: string
}

export function relativeTime(timestamp: number, now = Date.now()): string {
	const diff = Math.max(0, now - timestamp)
	const minutes = Math.floor(diff / 60_000)
	if (minutes < 1) return 'just now'
	if (minutes < 60) return `${minutes}m ago`
	const hours = Math.floor(minutes / 60)
	if (hours < 24) return `${hours}h ago`
	return `${Math.floor(hours / 24)}d ago`
}

export function digestCacheKey(
	storyId: string,
	settings: Pick<Settings, 'provider' | 'model'>,
	language: string,
): string {
	return `${CACHE_PREFIX}${storyId}:${settings.provider}:${settings.model.trim()}:${language.trim().toLowerCase()}`
}

export function isDigestCacheKeyForStory(key: string, storyId: string): boolean {
	return /^\d+$/.test(storyId) && key.startsWith(`${CACHE_PREFIX}${storyId}:`)
}

function normalizeDigest(value: unknown): CachedDigest | null {
	const parsed = storedDigestSchema.safeParse(value)
	if (!parsed.success) return null
	const entry = parsed.data
	if (!entry.discussion.trim()) return null

	const article = entry.article?.trim() ? entry.article : null
	const articleNotice = entry.articleNotice?.trim() ? entry.articleNotice : null
	if (!article && !articleNotice) return null

	const normalized: CachedDigest = {
		article,
		articleNotice,
		discussion: entry.discussion,
		createdAt: entry.createdAt,
		provider: entry.provider ?? '',
		model: entry.model ?? '',
		language: entry.language ?? '',
	}
	if (entry.storyId !== undefined) normalized.storyId = entry.storyId
	if (entry.title !== undefined) normalized.title = entry.title
	return normalized
}

export async function readDigest(key: string, now = Date.now()): Promise<CachedDigest | null> {
	const stored = await chrome.storage.local.get(key)
	const digest = normalizeDigest(stored[key])
	if (!digest) return null

	if (now - digest.createdAt > CACHE_TTL_MS) {
		await chrome.storage.local.remove(key)
		return null
	}

	return digest
}

export async function writeDigest(key: string, digest: CachedDigest): Promise<void> {
	await chrome.storage.local.set({ [key]: digest })
}

export async function listDigests(now = Date.now()): Promise<CachedDigestSummary[]> {
	const all = await chrome.storage.local.get(null)
	const entries: CachedDigestSummary[] = []

	for (const [key, raw] of Object.entries(all)) {
		if (!key.startsWith(CACHE_PREFIX)) continue

		const digest = normalizeDigest(raw)
		if (!digest || now - digest.createdAt > CACHE_TTL_MS) continue

		const storyId =
			typeof digest.storyId === 'string' && /^\d+$/.test(digest.storyId)
				? digest.storyId
				: key.slice(CACHE_PREFIX.length).split(':', 1)[0]
		if (!storyId || !/^\d+$/.test(storyId)) continue

		entries.push({
			key,
			storyId,
			title: digest.title?.trim() ? digest.title.trim() : null,
			createdAt: digest.createdAt,
			provider: digest.provider,
			model: digest.model,
			language: digest.language,
		})
	}

	return entries.sort((a, b) => b.createdAt - a.createdAt)
}

export async function removeDigest(key: string): Promise<void> {
	await chrome.storage.local.remove(key)
}

export async function clearDigests(): Promise<number> {
	const all = await chrome.storage.local.get(null)
	const keys = Object.keys(all).filter(
		(key) =>
			key.startsWith(CACHE_PREFIX) ||
			LEGACY_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix)),
	)
	if (keys.length > 0) await chrome.storage.local.remove(keys)
	return keys.length
}
