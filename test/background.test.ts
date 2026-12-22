import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '#extension/settings'
import type { PortServerMessage } from '#extension/protocol'
import { ProviderError, retryTransient, type StreamOptions } from '#llm/providers'
import {
	attachGeneratePort,
	handleRuntimeMessage,
	type BackgroundDeps,
	type GeneratePortLike,
} from '../src/background/handler.ts'
import { isExtensionPageSender, isOpenDigestSender } from '../src/background/sender.ts'

const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop'
const EXT_ORIGIN = `chrome-extension://${EXT_ID}/`

function createDeps(overrides: Partial<BackgroundDeps> = {}): BackgroundDeps {
	return {
		extensionId: EXT_ID,
		getUrl: (path) => `${EXT_ORIGIN}${path}`,
		openTab: vi.fn(async () => undefined),
		getSettings: vi.fn(async () => ({
			...DEFAULT_SETTINGS,
			apiKey: 'secret-key',
			model: 'gpt-4.1-mini',
		})),
		listModels: vi.fn(async () => ['gpt-4.1', 'gpt-4.1-mini']),
		streamCompletion: vi.fn(async ({ onDelta }: StreamOptions) => {
			onDelta('Hello ')
			onDelta('world')
		}),
		retryTransient: (task, options) =>
			retryTransient(task, { ...options, sleep: async () => undefined }),
		...overrides,
	}
}

function createFakePort(overrides: Partial<Pick<GeneratePortLike, 'name' | 'sender'>> = {}) {
	const posted: PortServerMessage[] = []
	const messageListeners: Array<(msg: unknown) => void> = []
	const disconnectListeners: Array<() => void> = []
	let disconnected = false

	const port: GeneratePortLike = {
		name: overrides.name ?? 'generate',
		sender: overrides.sender ?? { id: EXT_ID, url: `${EXT_ORIGIN}digest.html` },
		postMessage: (msg) => {
			posted.push(msg)
		},
		disconnect: () => {
			disconnected = true
		},
		onMessage: {
			addListener: (fn) => messageListeners.push(fn),
		},
		onDisconnect: {
			addListener: (fn) => disconnectListeners.push(fn),
		},
	}

	return {
		port,
		posted,
		isDisconnected: () => disconnected,
		emitMessage: (msg: unknown) => {
			for (const fn of messageListeners) fn(msg)
		},
		emitDisconnect: () => {
			for (const fn of disconnectListeners) fn()
		},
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

describe('attachGeneratePort', () => {
	it('disconnects unauthorized port senders immediately', () => {
		const deps = createDeps()
		const fake = createFakePort({
			sender: { id: EXT_ID, url: 'https://news.ycombinator.com/news' },
		})
		attachGeneratePort(fake.port, deps)
		expect(fake.isDisconnected()).toBe(true)
	})

	it('streams deltas and emits retrying + done on transient recovery', async () => {
		let attempts = 0
		const deps = createDeps({
			streamCompletion: vi.fn(async ({ onDelta }: StreamOptions) => {
				attempts++
				if (attempts === 1) {
					throw new ProviderError('Rate limited', true, 10)
				}
				onDelta('Chunk 1')
				onDelta('Chunk 2')
			}),
		})
		const fake = createFakePort()
		attachGeneratePort(fake.port, deps)

		fake.emitMessage({
			type: 'start',
			request: { system: 'sys', user: 'usr' },
		})

		await vi.waitFor(() => {
			expect(fake.posted.at(-1)).toEqual({ type: 'done' })
		})

		expect(fake.posted).toEqual([
			{ type: 'retrying', attempt: 1, delayMs: 10, reason: 'Rate limited' },
			{ type: 'delta', text: 'Chunk 1' },
			{ type: 'delta', text: 'Chunk 2' },
			{ type: 'done' },
		])
	})

	it('aborts the active stream when the port disconnects', async () => {
		let capturedSignal: AbortSignal | undefined
		const deps = createDeps({
			streamCompletion: vi.fn(async ({ signal }: StreamOptions) => {
				capturedSignal = signal
				await new Promise<void>((_resolve, reject) => {
					signal.addEventListener('abort', () => reject(new Error('Aborted')))
				})
			}),
		})
		const fake = createFakePort()
		attachGeneratePort(fake.port, deps)

		fake.emitMessage({
			type: 'start',
			request: { system: 'sys', user: 'usr' },
		})

		await vi.waitFor(() => {
			expect(capturedSignal).toBeDefined()
		})
		fake.emitDisconnect()
		expect(capturedSignal?.aborted).toBe(true)
	})

	it('returns an error on invalid start payloads', () => {
		const deps = createDeps()
		const fake = createFakePort()
		attachGeneratePort(fake.port, deps)

		fake.emitMessage({ type: 'start', request: { system: 123 } })
		expect(fake.posted).toEqual([{ type: 'error', message: 'Invalid generation request.' }])
	})

	it('sends keepalive pulses while a stream is running and ignores client pings', async () => {
		vi.useFakeTimers()
		try {
			const keepAlive = vi.fn()
			let finishStream!: () => void
			const deps = createDeps({
				keepAlive,
				keepAliveIntervalMs: 1000,
				streamCompletion: vi.fn(
					({ onDelta }: StreamOptions) =>
						new Promise<void>((resolve) => {
							finishStream = () => {
								onDelta('Done thinking')
								resolve()
							}
						}),
				),
			})
			const fake = createFakePort()
			attachGeneratePort(fake.port, deps)

			fake.emitMessage({ type: 'ping' })
			fake.emitMessage({
				type: 'start',
				request: { system: 'sys', user: 'usr' },
			})

			await vi.advanceTimersByTimeAsync(2500)
			fake.emitMessage({ type: 'ping' })

			expect(keepAlive).toHaveBeenCalledTimes(2)
			expect(fake.posted).toEqual([{ type: 'keepalive' }, { type: 'keepalive' }])

			finishStream()
			await vi.waitFor(() => {
				expect(fake.posted.at(-1)).toEqual({ type: 'done' })
			})

			await vi.advanceTimersByTimeAsync(3000)
			expect(keepAlive).toHaveBeenCalledTimes(2)
		} finally {
			vi.useRealTimers()
		}
	})
})
