import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '#extension/settings'
import { handleRuntimeMessage, type BackgroundDeps } from '../src/background/handler.ts'
import { isExtensionPageSender, isOpenDigestSender } from '../src/background/sender.ts'

const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop'
const EXT_ORIGIN = `chrome-extension://${EXT_ID}/`

function createDeps(overrides: Partial<BackgroundDeps> = {}): BackgroundDeps {
	return {
		extensionId: EXT_ID,
		getUrl: (path) => `${EXT_ORIGIN}${path}`,
		openTab: vi.fn(async () => undefined),
		listModels: vi.fn(async () => ['gpt-4.1', 'gpt-4.1-mini']),
		...overrides,
	}
}

describe('sender verification', () => {
	it('allows extension pages belonging to this extension', () => {
		expect(
			isExtensionPageSender({ id: EXT_ID, url: `${EXT_ORIGIN}options.html` }, EXT_ID, EXT_ORIGIN),
		).toBe(true)
		expect(
			isExtensionPageSender(
				{ id: EXT_ID, url: `${EXT_ORIGIN}digest.html?id=123` },
				EXT_ID,
				EXT_ORIGIN,
			),
		).toBe(true)
	})

	it('rejects content scripts, other extensions, and missing metadata', () => {
		expect(
			isExtensionPageSender(
				{ id: EXT_ID, url: 'https://news.ycombinator.com/news' },
				EXT_ID,
				EXT_ORIGIN,
			),
		).toBe(false)
		expect(
			isExtensionPageSender(
				{ id: 'other-extension', url: `${EXT_ORIGIN}options.html` },
				EXT_ID,
				EXT_ORIGIN,
			),
		).toBe(false)
		expect(isExtensionPageSender({ id: EXT_ID }, EXT_ID, EXT_ORIGIN)).toBe(false)
		expect(isExtensionPageSender(undefined, EXT_ID, EXT_ORIGIN)).toBe(false)
	})

	it('allows HN content script and extension pages for open-digest only', () => {
		expect(
			isOpenDigestSender(
				{ id: EXT_ID, url: 'https://news.ycombinator.com/item?id=123' },
				EXT_ID,
				EXT_ORIGIN,
			),
		).toBe(true)
		expect(
			isOpenDigestSender({ id: EXT_ID, url: `${EXT_ORIGIN}options.html` }, EXT_ID, EXT_ORIGIN),
		).toBe(true)
		expect(
			isOpenDigestSender({ id: EXT_ID, url: 'https://evil.example.com/' }, EXT_ID, EXT_ORIGIN),
		).toBe(false)
		expect(
			isOpenDigestSender({ id: EXT_ID, url: 'http://news.ycombinator.com/' }, EXT_ID, EXT_ORIGIN),
		).toBe(false)
	})
})

describe('handleRuntimeMessage', () => {
	it('opens digest tabs for HN content script senders with numeric ids', async () => {
		const deps = createDeps()
		const result = await handleRuntimeMessage(
			{ type: 'open-digest', id: '8863' },
			{ id: EXT_ID, url: 'https://news.ycombinator.com/news' },
			deps,
		)
		expect(result).toBeNull()
		expect(deps.openTab).toHaveBeenCalledWith(`${EXT_ORIGIN}digest.html?id=8863`)
	})

	it('rejects unauthorized list-models calls from content scripts', async () => {
		const deps = createDeps()
		await expect(
			handleRuntimeMessage(
				{ type: 'list-models', settings: DEFAULT_SETTINGS },
				{ id: EXT_ID, url: 'https://news.ycombinator.com/news' },
				deps,
			),
		).rejects.toThrow('Unauthorized request.')
	})

	it('rejects non-numeric story ids and invalid OpenAI base URLs', async () => {
		const deps = createDeps()
		await expect(
			handleRuntimeMessage(
				{ type: 'open-digest', id: '../options.html' },
				{ id: EXT_ID, url: 'https://news.ycombinator.com/news' },
				deps,
			),
		).rejects.toThrow('Invalid story id.')

		await expect(
			handleRuntimeMessage(
				{
					type: 'list-models',
					settings: { ...DEFAULT_SETTINGS, baseUrl: 'file:///etc/passwd' },
				},
				{ id: EXT_ID, url: `${EXT_ORIGIN}options.html` },
				deps,
			),
		).rejects.toThrow('Invalid provider base URL.')
	})

	it('lists models for authorized extension page senders', async () => {
		const deps = createDeps()
		const res = await handleRuntimeMessage(
			{ type: 'list-models', settings: DEFAULT_SETTINGS },
			{ id: EXT_ID, url: `${EXT_ORIGIN}options.html` },
			deps,
		)
		expect(res).toEqual({ models: ['gpt-4.1', 'gpt-4.1-mini'] })
	})
})
