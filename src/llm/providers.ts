import { z } from 'zod'
import { hasUsableKey, normalizeBaseUrl, type ProviderId, type Settings } from '#extension/settings'
import { parseSse } from './sse.ts'

const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages'
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=100'
const GOOGLE_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'
const LIST_TIMEOUT_MS = 20_000

const streamErrorPayloadSchema = z.object({
	message: z.string().optional(),
	type: z.string().optional(),
	code: z.union([z.number(), z.string()]).optional(),
})

const errorBodySchema = z.object({
	error: z.object({ message: z.string().optional() }).optional(),
	message: z.string().optional(),
})

const openAiDeltaSchema = z.object({
	error: z.unknown().optional(),
	choices: z
		.array(
			z.object({
				delta: z.object({ content: z.unknown().optional() }).optional(),
			}),
		)
		.optional(),
})

const anthropicDeltaSchema = z.object({
	type: z.string().optional(),
	error: z.unknown().optional(),
	delta: z
		.object({
			type: z.string().optional(),
			text: z.unknown().optional(),
		})
		.optional(),
})

const googleDeltaSchema = z.object({
	error: z.unknown().optional(),
	promptFeedback: z.object({ blockReason: z.unknown().optional() }).optional(),
	candidates: z
		.array(
			z.object({
				content: z
					.object({
						parts: z
							.array(
								z.object({
									text: z.unknown().optional(),
									thought: z.boolean().optional(),
								}),
							)
							.optional(),
					})
					.optional(),
			}),
		)
		.optional(),
})

const modelListWithDataSchema = z.object({
	data: z.array(z.object({ id: z.unknown().optional() })).optional(),
})

const googleModelsSchema = z.object({
	models: z
		.array(
			z.object({
				name: z.unknown().optional(),
				supportedGenerationMethods: z.unknown().optional(),
			}),
		)
		.optional(),
})

/**
 * A provider or network failure. `transient` marks failures worth retrying
 * (rate limits, overload, 5xx, dropped connections).
 */
export class ProviderError extends Error {
	readonly transient: boolean
	readonly retryAfterMs: number | null

	constructor(message: string, transient: boolean, retryAfterMs: number | null = null) {
		super(message)
		this.name = 'ProviderError'
		this.transient = transient
		this.retryAfterMs = retryAfterMs
	}
}

export function isTransientStatus(status: number): boolean {
	return status === 408 || status === 429 || status === 529 || (status >= 500 && status <= 504)
}

export type StreamOptions = {
	system: string
	user: string
	settings: Settings
	signal: AbortSignal
	onDelta: (text: string) => void
}

export async function streamCompletion(options: StreamOptions): Promise<void> {
	const model = options.settings.model.trim()
	if (!model) {
		throw new Error('No model is configured. Open HN Parallax settings and choose a model.')
	}
	if (!hasUsableKey(options.settings)) {
		throw new Error('No API key is configured. Open HN Parallax settings and add one.')
	}

	switch (options.settings.provider) {
		case 'openai':
			await streamOpenAi(options, model)
			return
		case 'anthropic':
			await streamAnthropic(options, model)
			return
		case 'google':
			await streamGoogle(options, model)
			return
		default: {
			const exhaustive: never = options.settings.provider
			throw new Error(`Unsupported provider: ${String(exhaustive)}`)
		}
	}
}

async function streamOpenAi(options: StreamOptions, model: string): Promise<void> {
	const baseUrl = normalizeBaseUrl(options.settings.baseUrl)
	const headers: Record<string, string> = {
		'content-type': 'application/json',
	}
	const key = options.settings.apiKey.trim()
	if (key) headers.authorization = `Bearer ${key}`

	const response = await request(`${baseUrl}/chat/completions`, {
		method: 'POST',
		headers,
		// No temperature: OpenAI reasoning models reject anything but the default.
		body: JSON.stringify({
			model,
			stream: true,
			messages: [
				{ role: 'system', content: options.system },
				{ role: 'user', content: options.user },
			],
		}),
		signal: options.signal,
	})

	await consume(response, 'openai', options.onDelta)
}

async function streamAnthropic(options: StreamOptions, model: string): Promise<void> {
	const key = options.settings.apiKey.trim()
	if (!key) throw new Error('Anthropic requires an API key.')

	const response = await request(ANTHROPIC_MESSAGES_URL, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-api-key': key,
			'anthropic-version': '2023-06-01',
			'anthropic-dangerous-direct-browser-access': 'true',
		},
		// No temperature: let each model use its provider default (reasoning/thinking models can reject or degrade on low values).
		body: JSON.stringify({
			model,
			max_tokens: 4096,
			stream: true,
			system: options.system,
			messages: [{ role: 'user', content: options.user }],
		}),
		signal: options.signal,
	})

	await consume(response, 'anthropic', options.onDelta)
}

async function streamGoogle(options: StreamOptions, model: string): Promise<void> {
	const key = options.settings.apiKey.trim()
	if (!key) throw new Error('Google Gemini requires an API key.')

	const cleanModel = model.replace(/^models\//, '')
	const url = `${GOOGLE_API_BASE}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`

	const response = await request(url, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-goog-api-key': key,
		},
		// No maxOutputTokens or temperature: thinking models count reasoning tokens
		// against maxOutputTokens and can loop or leak thoughts below default temperature.
		body: JSON.stringify({
			systemInstruction: { parts: [{ text: options.system }] },
			contents: [{ role: 'user', parts: [{ text: options.user }] }],
		}),
		signal: options.signal,
	})

	await consume(response, 'google', options.onDelta)
}

async function consume(
	response: Response,
	provider: ProviderId,
	onDelta: (text: string) => void,
): Promise<void> {
	if (!response.body) throw new Error('The provider returned an empty response.')
	let received = false
	for await (const data of parseSse(response.body)) {
		const text = extractDelta(provider, data)
		if (text) {
			received = true
			onDelta(text)
		}
	}
	if (!received) {
		throw new Error(
			'The provider finished without returning any text. Try a different model or prompt.',
		)
	}
}

export function extractDelta(provider: ProviderId, data: string): string {
	let parsed: unknown
	try {
		parsed = JSON.parse(data)
	} catch {
		return ''
	}

	switch (provider) {
		case 'openai': {
			const res = openAiDeltaSchema.safeParse(parsed)
			if (!res.success) return ''
			if (res.data.error !== undefined) throw providerStreamError(res.data.error)
			const content = res.data.choices?.[0]?.delta?.content
			return typeof content === 'string' ? content : ''
		}
		case 'anthropic': {
			const res = anthropicDeltaSchema.safeParse(parsed)
			if (!res.success) return ''
			if (res.data.type === 'error') throw providerStreamError(res.data.error)
			if (res.data.type === 'content_block_delta' && res.data.delta?.type === 'text_delta') {
				return typeof res.data.delta.text === 'string' ? res.data.delta.text : ''
			}
			return ''
		}
		case 'google': {
			const res = googleDeltaSchema.safeParse(parsed)
			if (!res.success) return ''
			if (res.data.error !== undefined) throw providerStreamError(res.data.error)
			const blocked = res.data.promptFeedback?.blockReason
			if (typeof blocked === 'string' && blocked) {
				throw new Error(`The provider blocked this response (${blocked}).`)
			}
			const parts = res.data.candidates?.[0]?.content?.parts
			if (!parts) return ''
			return parts
				.map((part) => (part.thought !== true && typeof part.text === 'string' ? part.text : ''))
				.join('')
		}
		default: {
			const exhaustive: never = provider
			throw new Error(`Unsupported provider: ${String(exhaustive)}`)
		}
	}
}

function providerStreamError(error: unknown): Error {
	const parsed = streamErrorPayloadSchema.safeParse(error)
	const payload = parsed.success ? parsed.data : {}
	const transient =
		payload.type === 'overloaded_error' ||
		payload.type === 'rate_limit_error' ||
		payload.code === 429 ||
		payload.code === 503 ||
		payload.code === 'rate_limit_exceeded'
	return new ProviderError(
		payload.message && payload.message.length > 0
			? payload.message
			: 'The provider returned an error.',
		transient,
	)
}

async function request(url: string, init: RequestInit): Promise<Response> {
	let response: Response
	try {
		response = await fetch(url, init)
	} catch (error) {
		if (init.signal?.aborted) {
			const reason: unknown = init.signal.reason
			if (reason instanceof Error && reason.name === 'TimeoutError') {
				throw new ProviderError('The provider did not respond in time.', true)
			}
			throw error
		}
		throw new ProviderError('Could not reach the provider. Check your network and base URL.', true)
	}

	if (!response.ok) {
		throw new ProviderError(
			await providerError(response),
			isTransientStatus(response.status),
			retryAfterMs(response.headers.get('retry-after')),
		)
	}
	return response
}

function retryAfterMs(value: string | null): number | null {
	if (!value) return null
	const seconds = Number(value)
	if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
	const date = Date.parse(value)
	return Number.isNaN(date) ? null : Math.max(0, date - Date.now())
}

async function providerError(response: Response): Promise<string> {
	let detail = ''
	try {
		const text = await response.text()
		try {
			const parsed = errorBodySchema.safeParse(JSON.parse(text))
			detail = parsed.success ? (parsed.data.error?.message ?? parsed.data.message ?? '') : text
		} catch {
			detail = text
		}
	} catch {
		// Ignore a body that cannot be read.
	}

	detail = detail.replace(/\s+/g, ' ').trim().slice(0, 400)
	const status = response.status
	const hint =
		status === 401 || status === 403
			? ' Check the API key and that it can access this model.'
			: status === 404
				? ' Check the model name and base URL.'
				: status === 429
					? ' The provider is rate-limiting requests.'
					: status >= 500
						? ' The provider had a server error.'
						: ''

	return `Provider error ${status}${detail ? `: ${detail}` : ''}${hint}`
}

export async function listModels(settings: Settings): Promise<string[]> {
	switch (settings.provider) {
		case 'openai':
			return listOpenAiModels(settings)
		case 'anthropic':
			return listAnthropicModels(settings)
		case 'google':
			return listGoogleModels(settings)
		default: {
			const exhaustive: never = settings.provider
			throw new Error(`Unsupported provider: ${String(exhaustive)}`)
		}
	}
}

async function listOpenAiModels(settings: Settings): Promise<string[]> {
	const baseUrl = normalizeBaseUrl(settings.baseUrl)
	const headers: Record<string, string> = {}
	const key = settings.apiKey.trim()
	if (key) headers.authorization = `Bearer ${key}`

	const response = await request(`${baseUrl}/models`, {
		headers,
		signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
	})
	const parsed = modelListWithDataSchema.safeParse(await response.json())
	if (!parsed.success) return []
	return (parsed.data.data ?? [])
		.map((model) => model.id)
		.filter((id): id is string => typeof id === 'string' && id.length > 0)
		.sort((a, b) => a.localeCompare(b))
}

async function listAnthropicModels(settings: Settings): Promise<string[]> {
	const key = settings.apiKey.trim()
	if (!key) throw new Error('Add an Anthropic API key first.')

	const response = await request(ANTHROPIC_MODELS_URL, {
		headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
		signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
	})
	const parsed = modelListWithDataSchema.safeParse(await response.json())
	if (!parsed.success) return []
	return (parsed.data.data ?? [])
		.map((model) => model.id)
		.filter((id): id is string => typeof id === 'string' && id.length > 0)
		.sort((a, b) => a.localeCompare(b))
}

async function listGoogleModels(settings: Settings): Promise<string[]> {
	const key = settings.apiKey.trim()
	if (!key) throw new Error('Add a Google AI API key first.')

	const response = await request(`${GOOGLE_API_BASE}/models?pageSize=1000`, {
		headers: { 'x-goog-api-key': key },
		signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
	})
	const parsed = googleModelsSchema.safeParse(await response.json())
	if (!parsed.success) return []
	return (parsed.data.models ?? [])
		.filter((model) => {
			const methods = model.supportedGenerationMethods
			return !Array.isArray(methods) || methods.includes('generateContent')
		})
		.map((model) => (typeof model.name === 'string' ? model.name.replace(/^models\//, '') : ''))
		.filter((name) => name.length > 0)
		.sort((a, b) => a.localeCompare(b))
}
