import { errorMessage } from '#extension/errors'
import type { RuntimeRequest } from '#extension/protocol'

const GENERATE_CLASS = 'hn-parallax-generate'
const COMMENT_LINK_PATTERN = /\bcomments?\b|\bdiscuss\b/i

function storyIdFromHref(href: string | null): string | null {
	if (!href) return null
	try {
		const url = new URL(href, location.href)
		if (url.hostname !== location.hostname || url.pathname !== '/item') {
			return null
		}
		const id = url.searchParams.get('id')
		return id && /^\d+$/.test(id) ? id : null
	} catch {
		return null
	}
}

async function requestOpenDigest(id: string): Promise<void> {
	const message: RuntimeRequest = { type: 'open-digest', id }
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
	if (!raw || typeof raw !== 'object' || !('ok' in raw)) {
		throw new Error('The extension background did not respond. Reload the extension and try again.')
	}
	if (raw.ok !== true) {
		const reason =
			'error' in raw && typeof raw.error === 'string' && raw.error
				? raw.error
				: 'The request failed.'
		throw new Error(reason)
	}
}

function openDigest(id: string): void {
	void requestOpenDigest(id).catch((error: unknown) => {
		window.alert(errorMessage(error))
	})
}

function injectGenerateLinks(): void {
	for (const cell of document.querySelectorAll<HTMLElement>('td.subtext')) {
		const container = cell.querySelector<HTMLElement>('.subline') ?? cell
		if (container.querySelector(`.${GENERATE_CLASS}`)) continue

		const commentLink = [...container.querySelectorAll<HTMLAnchorElement>('a[href]')]
			.reverse()
			.find(
				(anchor) =>
					COMMENT_LINK_PATTERN.test(anchor.textContent ?? '') &&
					storyIdFromHref(anchor.getAttribute('href')) !== null,
			)
		if (!commentLink) continue

		const id = storyIdFromHref(commentLink.getAttribute('href'))
		if (!id) continue

		const link = document.createElement('a')
		link.className = GENERATE_CLASS
		link.href = chrome.runtime.getURL(`digest.html?id=${id}`)
		link.textContent = 'generate'
		link.title = 'Generate an HN Parallax digest for this story'
		link.dataset.storyId = id
		link.addEventListener('click', (event) => {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
				return
			}
			event.preventDefault()
			openDigest(id)
		})

		commentLink.after(document.createTextNode(' | '), link)
	}
}

if (document.readyState === 'loading') {
	document.addEventListener('DOMContentLoaded', injectGenerateLinks, {
		once: true,
	})
} else {
	injectGenerateLinks()
}
