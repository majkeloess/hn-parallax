import { z } from 'zod'

export const SETTINGS_KEY = 'settings'
export const DEFAULT_BASE_URL = 'https://api.openai.com/v1'

export const LANGUAGES: readonly string[] = [
	'English',
	'Polish',
	'German',
	'French',
	'Spanish',
	'Italian',
	'Portuguese',
	'Dutch',
	'Swedish',
	'Norwegian',
	'Danish',
	'Finnish',
	'Czech',
	'Slovak',
	'Ukrainian',
	'Russian',
	'Turkish',
	'Greek',
	'Romanian',
	'Hungarian',
	'Arabic',
	'Hebrew',
	'Hindi',
	'Japanese',
	'Korean',
	'Chinese (Simplified)',
	'Chinese (Traditional)',
	'Indonesian',
	'Vietnamese',
	'Thai',
]

export const providerIdSchema = z.enum(['openai', 'anthropic', 'google'])
export type ProviderId = z.infer<typeof providerIdSchema>

export const settingsSchema = z.object({
	provider: providerIdSchema,
	apiKey: z.string(),
	baseUrl: z.string(),
	model: z.string(),
	language: z.string(),
})

export type Settings = z.infer<typeof settingsSchema>

export type SafeConfig = {
	configured: boolean
	hasKey: boolean
	provider: ProviderId
	model: string
	language: string
}

export const DEFAULT_SETTINGS: Settings = {
	provider: 'openai',
	apiKey: '',
	baseUrl: DEFAULT_BASE_URL,
	model: '',
	language: 'English',
}

const rawSettingsSchema = z.record(z.string(), z.unknown())

export function isProvider(value: unknown): value is ProviderId {
	return providerIdSchema.safeParse(value).success
}

export function normalizeBaseUrl(input: string): string {
	const trimmed = input.trim()
	if (!trimmed) return DEFAULT_BASE_URL
	const withoutSlash = trimmed.replace(/\/+$/, '')
	try {
		const parsed = new URL(withoutSlash)
		if (parsed.pathname === '' || parsed.pathname === '/') {
			return `${withoutSlash}/v1`
		}
	} catch {
		// Leave invalid input untouched so validation can report it.
	}
	return withoutSlash
}

export function isValidBaseUrl(value: string): boolean {
	try {
		const url = new URL(value)
		return (url.protocol === 'https:' || url.protocol === 'http:') && Boolean(url.hostname)
	} catch {
		return false
	}
}

export function isCustomOpenAiBase(baseUrl: string): boolean {
	return normalizeBaseUrl(baseUrl) !== DEFAULT_BASE_URL
}

export function usesUnencryptedApiKey(
	settings: Pick<Settings, 'provider' | 'baseUrl' | 'apiKey'>,
): boolean {
	return (
		settings.provider === 'openai' &&
		/^http:\/\//i.test(settings.baseUrl.trim()) &&
		settings.apiKey.trim().length > 0
	)
}

export function mergeSettings(raw: unknown): Settings {
	const parsed = rawSettingsSchema.safeParse(raw)
	const value = parsed.success ? parsed.data : {}
	const providerResult = providerIdSchema.safeParse(value.provider)
	const apiKey = typeof value.apiKey === 'string' ? value.apiKey : ''
	const baseUrl =
		typeof value.baseUrl === 'string' && value.baseUrl.trim()
			? normalizeBaseUrl(value.baseUrl)
			: DEFAULT_SETTINGS.baseUrl
	const model = typeof value.model === 'string' ? value.model.trim() : ''
	const language =
		typeof value.language === 'string' && value.language.trim()
			? value.language.trim()
			: DEFAULT_SETTINGS.language

	return {
		provider: providerResult.success ? providerResult.data : DEFAULT_SETTINGS.provider,
		apiKey,
		baseUrl,
		model,
		language,
	}
}

export function hasUsableKey(settings: Settings): boolean {
	if (settings.apiKey.trim()) return true
	// A custom OpenAI-compatible endpoint may be a local server (Ollama, LM Studio)
	// that does not require a key.
	return settings.provider === 'openai' && isCustomOpenAiBase(settings.baseUrl)
}

export function isConfigured(settings: Settings): boolean {
	return settings.model.trim().length > 0 && hasUsableKey(settings)
}

export function safeConfig(settings: Settings): SafeConfig {
	return {
		configured: isConfigured(settings),
		hasKey: hasUsableKey(settings),
		provider: settings.provider,
		model: settings.model,
		language: settings.language,
	}
}

export async function getSettings(): Promise<Settings> {
	const stored = await chrome.storage.local.get(SETTINGS_KEY)
	return mergeSettings(stored[SETTINGS_KEY])
}

export async function saveSettings(settings: Settings): Promise<void> {
	await chrome.storage.local.set({ [SETTINGS_KEY]: settings })
}
