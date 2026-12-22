import { parseRuntimeRequest } from '#extension/protocol'
import { isValidBaseUrl, mergeSettings, type Settings } from '#extension/settings'
import { listModels } from '#llm/providers'
import { isExtensionPageSender, isOpenDigestSender, type SenderLike } from './sender.ts'

export type BackgroundDeps = {
	extensionId: string
	getUrl: (path: string) => string
	openTab: (url: string) => Promise<void>
	listModels: (settings: Settings) => Promise<string[]>
}

export function createChromeDeps(): BackgroundDeps {
	return {
		extensionId: chrome.runtime.id,
		getUrl: (path) => chrome.runtime.getURL(path),
		openTab: async (url) => {
			await chrome.tabs.create({ url })
		},
		listModels,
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
