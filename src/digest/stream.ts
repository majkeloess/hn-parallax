import { abortError } from '#extension/errors'
import {
	parsePortServerMessage,
	type GenerateRequest,
	type PortClientMessage,
} from '#extension/protocol'

const PING_INTERVAL_MS = 20_000

export type StreamHandlers = {
	onDelta: (text: string) => void
	onRetry: (attempt: number, delayMs: number) => void
}

/** Streams one generation through the background worker, which holds the API key. */
export function streamOverPort(
	request: GenerateRequest,
	signal: AbortSignal,
	handlers: StreamHandlers,
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(abortError())
			return
		}

		const port = chrome.runtime.connect({ name: 'generate' })
		let settled = false
		const pingTimer = window.setInterval(() => {
			try {
				port.postMessage({ type: 'ping' } satisfies PortClientMessage)
			} catch {
				// Port is already closed; onDisconnect handles settlement.
			}
		}, PING_INTERVAL_MS)

		const settle = (error?: Error): void => {
			if (settled) return
			settled = true
			window.clearInterval(pingTimer)
			signal.removeEventListener('abort', onAbort)
			port.disconnect()
			if (error) reject(error)
			else resolve()
		}

		function onAbort(): void {
			settle(abortError())
		}
		signal.addEventListener('abort', onAbort, { once: true })

		port.onMessage.addListener((raw: unknown) => {
			if (settled) return
			const message = parsePortServerMessage(raw)
			if (!message) return
			switch (message.type) {
				case 'delta':
					if (message.text) handlers.onDelta(message.text)
					return
				case 'retrying':
					handlers.onRetry(message.attempt, message.delayMs)
					return
				case 'keepalive':
					return
				case 'done':
					settle()
					return
				case 'error':
					settle(new Error(message.message || 'Generation failed.'))
					return
				default: {
					const exhaustive: never = message
					settle(new Error(`Unexpected stream message: ${String(exhaustive)}`))
				}
			}
		})

		port.onDisconnect.addListener(() => {
			settle(
				new Error('The extension background stopped before finishing. Reload the page and retry.'),
			)
		})

		port.postMessage({ type: 'start', request } satisfies PortClientMessage)
	})
}
