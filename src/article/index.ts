import { errorMessage } from '#extension/errors'
import type { Story } from '#hn'
import { extractArticle } from './extract.ts'
import { fetchArticleHtml } from './fetch.ts'

export { extractArticle } from './extract.ts'
export type { ExtractedArticle } from './extract.ts'
export { ARTICLE_FETCH_TIMEOUT_MS, fetchArticleHtml, isBlockedArticleHost } from './fetch.ts'
export type { ArticlePayload } from './fetch.ts'

export type ArticleSource = 'web' | 'hn'

export type ArticleResult =
	| { kind: 'ready'; text: string; source: ArticleSource }
	| { kind: 'unavailable'; reason: string | null }

export async function loadArticle(story: Story, signal: AbortSignal): Promise<ArticleResult> {
	if (story.url) {
		try {
			const payload = await fetchArticleHtml(story.url, signal)
			const text = extractArticle(payload.html, payload.finalUrl, payload.contentType).text.trim()
			if (text) return { kind: 'ready', text, source: 'web' }
			if (story.selfText) {
				return { kind: 'ready', text: story.selfText, source: 'hn' }
			}
			return {
				kind: 'unavailable',
				reason: 'No readable article text was found on the page.',
			}
		} catch (error) {
			if (signal.aborted) throw error
			if (story.selfText) {
				return { kind: 'ready', text: story.selfText, source: 'hn' }
			}
			return { kind: 'unavailable', reason: errorMessage(error) }
		}
	}

	if (story.selfText) {
		return { kind: 'ready', text: story.selfText, source: 'hn' }
	}
	return { kind: 'unavailable', reason: null }
}
