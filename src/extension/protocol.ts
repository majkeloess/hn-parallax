import { z } from 'zod'
import { settingsSchema, type Settings } from './settings.ts'

export const MAX_STREAM_ATTEMPTS = 3

export const generateRequestSchema = z.object({
	system: z.string(),
	user: z.string(),
})
export type GenerateRequest = z.infer<typeof generateRequestSchema>

export const runtimeRequestSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('list-models'), settings: settingsSchema }),
	z.object({ type: z.literal('open-digest'), id: z.string() }),
])
export type RuntimeRequest = z.infer<typeof runtimeRequestSchema>

const runtimeResponseSchema = z.discriminatedUnion('ok', [
	z.object({ ok: z.literal(true), data: z.unknown() }),
	z.object({ ok: z.literal(false), error: z.string() }),
])

export type RuntimeResponse<T = unknown> = { ok: true; data: T } | { ok: false; error: string }

export const portClientMessageSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('start'),
		request: generateRequestSchema,
	}),
	z.object({ type: z.literal('ping') }),
])
export type PortClientMessage = z.infer<typeof portClientMessageSchema>

export const portServerMessageSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('delta'), text: z.string() }),
	z.object({
		type: z.literal('retrying'),
		attempt: z.number(),
		delayMs: z.number(),
		reason: z.string(),
	}),
	z.object({ type: z.literal('keepalive') }),
	z.object({ type: z.literal('done') }),
	z.object({ type: z.literal('error'), message: z.string() }),
])
export type PortServerMessage = z.infer<typeof portServerMessageSchema>

const modelListDataSchema = z.object({
	models: z.array(z.string()),
})

export function parseRuntimeRequest(raw: unknown): RuntimeRequest | null {
	const parsed = runtimeRequestSchema.safeParse(raw)
	return parsed.success ? parsed.data : null
}

export function parsePortClientMessage(raw: unknown): PortClientMessage | null {
	const parsed = portClientMessageSchema.safeParse(raw)
	return parsed.success ? parsed.data : null
}

export function parsePortServerMessage(raw: unknown): PortServerMessage | null {
	const parsed = portServerMessageSchema.safeParse(raw)
	return parsed.success ? parsed.data : null
}

export async function sendRuntimeMessage<T>(
	message: RuntimeRequest,
	dataSchema: z.ZodType<T>,
): Promise<T> {
	let raw: unknown
	try {
		raw = await chrome.runtime.sendMessage(message)
	} catch (error) {
		if (
			error instanceof Error &&
			/context invalidated|receiving end does not exist/i.test(error.message)
		) {
			throw new Error('HN Parallax was reloaded. Refresh the page and try again.')
		}
		throw error
	}

	if (raw === undefined) {
		throw new Error('The extension background did not respond. Reload the extension and try again.')
	}

	const response = runtimeResponseSchema.safeParse(raw)
	if (!response.success) {
		throw new Error('The extension background returned an unexpected response.')
	}
	if (!response.data.ok) {
		throw new Error(response.data.error || 'The request failed.')
	}

	const data = dataSchema.safeParse(response.data.data)
	if (!data.success) {
		throw new Error('The extension background returned invalid data.')
	}
	return data.data
}

export async function requestModelList(settings: Settings): Promise<string[]> {
	const result = await sendRuntimeMessage({ type: 'list-models', settings }, modelListDataSchema)
	return result.models
}
