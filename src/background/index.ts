import { errorMessage } from '#extension/errors'
import type { RuntimeResponse } from '#extension/protocol'
import { createChromeDeps, handleRuntimeMessage } from './handler.ts'

const deps = createChromeDeps()

chrome.runtime.onInstalled.addListener((details) => {
	if (details.reason === 'install') void chrome.runtime.openOptionsPage()
})

chrome.action.onClicked.addListener(() => {
	void chrome.runtime.openOptionsPage()
})

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
	void handleRuntimeMessage(message, sender, deps).then(
		(data) => sendResponse({ ok: true, data } satisfies RuntimeResponse),
		(error: unknown) =>
			sendResponse({
				ok: false,
				error: errorMessage(error),
			} satisfies RuntimeResponse),
	)
	return true
})
