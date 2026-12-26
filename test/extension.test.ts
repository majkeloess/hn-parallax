import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	digestCacheKey,
	isDigestCacheKeyForStory,
	listDigests,
	readDigest,
	relativeTime,
	removeDigest,
	type CachedDigest,
} from '#extension/cache'
import { parseRuntimeRequest } from '#extension/protocol'
import {
	DEFAULT_BASE_URL,
	DEFAULT_SETTINGS,
	hasUsableKey,
	isConfigured,
	isValidBaseUrl,
	mergeSettings,
	normalizeBaseUrl,
	usesUnencryptedApiKey,
} from '#extension/settings'

const NOW = 1_800_000_000_000

function stubStored(
	value: unknown,
	remove: (keys: string) => Promise<void> = async () => undefined,
): void {
	vi.stubGlobal('chrome', {
		storage: {
			local: {
				get: async (key: string) => ({ [key]: value }),
				remove,
			},
		},
	})
}

function stubAll(
	entries: Record<string, unknown>,
	remove: (keys: string | string[]) => Promise<void> = async () => undefined,
): void {
	vi.stubGlobal('chrome', {
		storage: {
			local: {
				get: async (key: string | null) =>
					key === null ? { ...entries } : key in entries ? { [key]: entries[key] } : {},
				remove,
			},
		},
	})
}

function digest(overrides: Partial<CachedDigest> = {}): CachedDigest {
	return {
		article: 'What the article says.',
		articleNotice: null,
		discussion: 'What commenters think.',
		createdAt: NOW - 60_000,
		provider: 'openai',
		model: 'gpt-4.1-mini',
		language: 'English',
		...overrides,
	}
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('settings', () => {
	it('normalizes base URLs cleanly', () => {
		expect(normalizeBaseUrl('https://api.openai.com')).toBe('https://api.openai.com/v1')
		expect(normalizeBaseUrl('https://api.openai.com/')).toBe('https://api.openai.com/v1')
		expect(normalizeBaseUrl('http://localhost:11434')).toBe('http://localhost:11434/v1')
		expect(normalizeBaseUrl('https://openrouter.ai/api/v1/')).toBe('https://openrouter.ai/api/v1')
		expect(normalizeBaseUrl('   ')).toBe(DEFAULT_BASE_URL)
	})

	it('repairs invalid stored settings', () => {
		expect(mergeSettings(null)).toEqual(DEFAULT_SETTINGS)
		expect(
			mergeSettings({
				provider: 'unknown',
				model: '  gpt-4.1-mini ',
				language: '  ',
			}),
		).toEqual({
			...DEFAULT_SETTINGS,
			model: 'gpt-4.1-mini',
		})
		expect(mergeSettings({ provider: 'anthropic', apiKey: 5 })).toEqual({
			...DEFAULT_SETTINGS,
			provider: 'anthropic',
		})
		expect(mergeSettings({ baseUrl: 'https://example.com/' }).baseUrl).toBe(
			'https://example.com/v1',
		)
	})

	it('enforces provider key requirements', () => {
		const local = mergeSettings({
			provider: 'openai',
			baseUrl: 'http://localhost:11434/v1',
			model: 'llama3.2',
		})
		expect(hasUsableKey(local)).toBe(true)
		expect(isConfigured(local)).toBe(true)

		const openai = mergeSettings({
			provider: 'openai',
			baseUrl: DEFAULT_BASE_URL,
			model: 'gpt-4.1-mini',
		})
		expect(hasUsableKey(openai)).toBe(false)
		expect(isConfigured(openai)).toBe(false)

		expect(
			hasUsableKey(
				mergeSettings({
					provider: 'anthropic',
					baseUrl: 'http://localhost:1234/v1',
				}),
			),
		).toBe(false)
		expect(hasUsableKey(mergeSettings({ provider: 'google' }))).toBe(false)
		expect(isConfigured(mergeSettings({ provider: 'anthropic', apiKey: 'k', model: 'm' }))).toBe(
			true,
		)
	})

	it('validates base URL schemes', () => {
		expect(isValidBaseUrl('https://example.com/v1')).toBe(true)
		expect(isValidBaseUrl('http://localhost:11434/v1')).toBe(true)
		expect(isValidBaseUrl('file:///etc/passwd')).toBe(false)
		expect(isValidBaseUrl('not a url')).toBe(false)
	})

	it('flags unencrypted API keys only for plain HTTP OpenAI-compatible endpoints', () => {
		expect(
			usesUnencryptedApiKey({
				provider: 'openai',
				baseUrl: 'http://example.com/v1',
				apiKey: 'sk-test',
			}),
		).toBe(true)
		expect(
			usesUnencryptedApiKey({
				provider: 'openai',
				baseUrl: 'http://localhost:11434/v1',
				apiKey: '   ',
			}),
		).toBe(false)
		expect(
			usesUnencryptedApiKey({
				provider: 'openai',
				baseUrl: 'https://api.openai.com/v1',
				apiKey: 'sk-test',
			}),
		).toBe(false)
		expect(
			usesUnencryptedApiKey({
				provider: 'anthropic',
				baseUrl: 'http://localhost:11434/v1',
				apiKey: 'sk-ant-test',
			}),
		).toBe(false)
		expect(
			usesUnencryptedApiKey({
				provider: 'google',
				baseUrl: 'http://localhost:11434/v1',
				apiKey: 'AIza-test',
			}),
		).toBe(false)
	})
})

describe('cache & relativeTime', () => {
	it('formats relative elapsed time', () => {
		expect(relativeTime(NOW - 20_000, NOW)).toBe('just now')
		expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe('5m ago')
		expect(relativeTime(NOW - 3 * 60 * 60_000, NOW)).toBe('3h ago')
		expect(relativeTime(NOW - 2 * 24 * 60 * 60_000, NOW)).toBe('2d ago')
		expect(relativeTime(NOW + 10_000, NOW)).toBe('just now')
	})

	it('builds distinct cache keys by provider, model, and language', () => {
		const base = digestCacheKey('42', { provider: 'openai', model: 'gpt-4.1-mini' }, 'Polish')
		expect(base).toBe('digest:v2:42:openai:gpt-4.1-mini:polish')
		expect(digestCacheKey('42', { provider: 'openai', model: 'gpt-4.1-mini' }, 'polish')).toBe(base)
		expect(digestCacheKey('42', { provider: 'anthropic', model: 'claude' }, 'Polish')).not.toBe(
			base,
		)
	})

	it('reads valid digests, rejects incomplete ones, and prunes expired ones', async () => {
		stubStored(digest())
		expect(await readDigest('key', NOW)).toEqual(digest())

		const noticeOnly = digest({ article: null, articleNotice: 'HTTP 403.' })
		stubStored(noticeOnly)
		expect(await readDigest('key', NOW)).toEqual(noticeOnly)

		stubStored({ markdown: 'old single digest', createdAt: NOW })
		expect(await readDigest('key', NOW)).toBeNull()

		stubStored(digest({ article: null, articleNotice: null }))
		expect(await readDigest('key', NOW)).toBeNull()

		stubStored(digest({ discussion: '  ' }))
		expect(await readDigest('key', NOW)).toBeNull()

		const remove = vi.fn(async () => undefined)
		stubStored(digest({ createdAt: NOW - 15 * 24 * 60 * 60 * 1000 }), remove)
		expect(await readDigest('key', NOW)).toBeNull()
		expect(remove).toHaveBeenCalledWith('key')
	})

	it('validates v2 cache keys for exact story ids', () => {
		expect(isDigestCacheKeyForStory('digest:v2:8863:openai:gpt-4o-mini:english', '8863')).toBe(true)
		expect(isDigestCacheKeyForStory('digest:v2:88631:openai:gpt-4o-mini:english', '8863')).toBe(
			false,
		)
		expect(isDigestCacheKeyForStory('digest:v1:8863', '8863')).toBe(false)
		expect(isDigestCacheKeyForStory('digest:v2:abc:openai:gpt:english', 'abc')).toBe(false)
	})

	it('lists valid digests newest first and removes individual keys', async () => {
		stubAll({
			'digest:v2:100:openai:gpt-4.1:english': digest({
				createdAt: NOW - 10_000,
				model: 'gpt-4.1',
				title: 'Newer story',
			}),
			'digest:v2:200:openai:gpt-4.1-mini:polish': digest({
				createdAt: NOW - 5 * 60_000,
				provider: 'anthropic',
				model: 'claude-sonnet-4',
				language: 'Polish',
			}),
			'digest:v2:300:openai:gpt-4.1-mini:english': digest({
				createdAt: NOW - 15 * 24 * 60 * 60 * 1000,
			}),
			'digest:v1:old': { markdown: 'old' },
		})

		expect(await listDigests(NOW)).toEqual([
			{
				key: 'digest:v2:100:openai:gpt-4.1:english',
				storyId: '100',
				title: 'Newer story',
				createdAt: NOW - 10_000,
				provider: 'openai',
				model: 'gpt-4.1',
				language: 'English',
			},
			{
				key: 'digest:v2:200:openai:gpt-4.1-mini:polish',
				storyId: '200',
				title: null,
				createdAt: NOW - 5 * 60_000,
				provider: 'anthropic',
				model: 'claude-sonnet-4',
				language: 'Polish',
			},
		])

		const remove = vi.fn(async () => undefined)
		stubAll({}, remove)
		await removeDigest('digest:v2:100:openai:gpt-4.1:english')
		expect(remove).toHaveBeenCalledWith('digest:v2:100:openai:gpt-4.1:english')
	})
})

describe('protocol boundary parsers', () => {
	it('parses valid runtime messages and rejects malformed shapes', () => {
		expect(parseRuntimeRequest({ type: 'open-digest', id: '42' })).toEqual({
			type: 'open-digest',
			id: '42',
		})
		expect(parseRuntimeRequest({ type: 'open-digest', id: 42 })).toBeNull()
		expect(parseRuntimeRequest({ type: 'unknown' })).toBeNull()
	})
})
