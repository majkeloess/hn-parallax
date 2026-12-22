import { errorMessage } from '#extension/errors'
import {
	parsePortClientMessage,
	parseRuntimeRequest,
	type PortServerMessage,
} from '#extension/protocol'
import { getSettings, isValidBaseUrl, mergeSettings, type Settings } from '#extension/settings'
import {
	listModels,
	retryTransient,
	streamCompletion,
	type RetryInfo,
	type StreamOptions,
} from '#llm/providers'
import { isExtensionPageSender, isOpenDigestSender, type SenderLike } from './sender.ts'

export const KEEPALIVE_INTERVAL_MS = 20_000

export type BackgroundDeps = {
	extensionId: string
	getUrl: (path: string) => string
	openTab: (url: string) => Promise<void>
	getSettings: () => Promise<Settings>
	listModels: (settings: Settings) => Promise<string[]>
	streamCompletion: (options: StreamOptions) => Promise<void>
	retryTransient: (
		task: (markOutput: () => void) => Promise<void>,
		options: { signal: AbortSignal; onRetry: (info: RetryInfo) => void },
	) => Promise<void>
	keepAlive?: () => void
	keepAliveIntervalMs?: number
}

export type GeneratePortLike = {
	name: string
	sender?: SenderLike | undefined
	postMessage: (message: PortServerMessage) => void
	disconnect: () => void
	onMessage: { addListener: (fn: (message: unknown) => void) => void }
	onDisconnect: { addListener: (fn: () => void) => void }
}

export function createChromeDeps(): BackgroundDeps {
	return {
		extensionId: chrome.runtime.id,
		getUrl: (path) => chrome.runtime.getURL(path),
		openTab: async (url) => {
			await chrome.tabs.create({ url })
		},
		getSettings,
		listModels,
		streamCompletion,
		retryTransient,
		keepAlive: () => {
			void chrome.runtime.getPlatformInfo().catch(() => undefined)
		},
	}
}

export async function handleRuntimeMessage(
	rawMessage: unknown,
	sender: SenderLike | undefined,
	deps: BackgroundDeps,
): Promise<unknown> {
	const message = parseRuntimeRequest(rawMessage)
	if (!message) throw new Error('Unknown request.')

	const extensionOriginUrl = deps.getUrl('')

	switch (message.type) {
		case 'list-models': {
			if (!isExtensionPageSender(sender, deps.extensionId, extensionOriginUrl)) {
				throw new Error('Unauthorized request.')
			}
			const settings = mergeSettings(message.settings)
			if (settings.provider === 'openai' && !isValidBaseUrl(settings.baseUrl)) {
				throw new Error('Invalid provider base URL.')
			}
			return { models: await deps.listModels(settings) }
		}
		case 'open-digest': {
			if (!isOpenDigestSender(sender, deps.extensionId, extensionOriginUrl)) {
				throw new Error('Unauthorized request.')
			}
			if (!/^\d+$/.test(message.id)) {
				throw new Error('Invalid story id.')
			}
			await deps.openTab(deps.getUrl(`digest.html?id=${message.id}`))
			return null
		}
		default: {
			const exhaustive: never = message
			throw new Error(`Unknown request: ${String(exhaustive)}`)
		}
	}
}

// One port per section stream. The page stops a stream by disconnecting its port.
export function attachGeneratePort(port: GeneratePortLike, deps: BackgroundDeps): void {
	if (port.name !== 'generate') return
	if (!isExtensionPageSender(port.sender, deps.extensionId, deps.getUrl(''))) {
		port.disconnect()
		return
	}

	const controller = new AbortController()
	let started = false
	let keepAliveTimer: ReturnType<typeof setInterval> | null = null

	const stopKeepAlive = (): void => {
		if (keepAliveTimer === null) return
		clearInterval(keepAliveTimer)
		keepAliveTimer = null
	}

	const post = (message: PortServerMessage): void => {
		try {
			port.postMessage(message)
		} catch {
			// The page closed the port.
		}
	}

	port.onDisconnect.addListener(() => {
		stopKeepAlive()
		controller.abort()
	})
	port.onMessage.addListener((raw: unknown) => {
		const message = parsePortClientMessage(raw)
		if (!message) {
			if (started) return
			started = true
			post({ type: 'error', message: 'Invalid generation request.' })
			return
		}
		if (message.type === 'ping') return
		if (started) return
		started = true

		// Chrome MV3 terminates idle service workers after 30s without extension
		// API or port activity; pulse while streaming so long model reasoning survives.
		const intervalMs = deps.keepAliveIntervalMs ?? KEEPALIVE_INTERVAL_MS
		keepAliveTimer = setInterval(() => {
			deps.keepAlive?.()
			post({ type: 'keepalive' })
		}, intervalMs)

		void (async () => {
			try {
				const settings = await deps.getSettings()
				await deps.retryTransient(
					(markOutput) =>
						deps.streamCompletion({
							settings,
							system: message.request.system,
							user: message.request.user,
							signal: controller.signal,
							onDelta: (text) => {
								markOutput()
								post({ type: 'delta', text })
							},
						}),
					{
						signal: controller.signal,
						onRetry: (info) => post({ type: 'retrying', ...info }),
					},
				)
				post({ type: 'done' })
			} catch (error) {
				post({
					type: 'error',
					message: controller.signal.aborted ? 'Stopped.' : errorMessage(error),
				})
			} finally {
				stopKeepAlive()
			}
		})()
	})
}
