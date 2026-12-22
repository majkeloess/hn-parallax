import type { CachedDigest } from '#extension/cache'
import type { SafeConfig } from '#extension/settings'

export const DEFAULT_ARTICLE_NOTICE = 'No article text was available for this story.'

export type SectionId = 'article' | 'discussion'

export const SECTIONS: readonly SectionId[] = ['article', 'discussion']

export type SectionState =
	| { status: 'idle'; runId: number }
	| { status: 'busy'; runId: number; phase: string; markdown: string }
	| { status: 'done'; runId: number; markdown: string }
	| { status: 'unavailable'; runId: number; notice: string }
	| { status: 'stopped'; runId: number; markdown: string; notice: string }
	| {
			status: 'error'
			runId: number
			markdown: string
			notice: string
			failedPhase?: string | undefined
	  }

export type DigestSections = Record<SectionId, SectionState>

export function createInitialSections(): DigestSections {
	return {
		article: { status: 'idle', runId: 0 },
		discussion: { status: 'idle', runId: 0 },
	}
}

export function startSection(
	current: SectionState,
	phase: string,
): Extract<SectionState, { status: 'busy' }> {
	return {
		status: 'busy',
		runId: current.runId + 1,
		phase,
		markdown: '',
	}
}

export function updateSectionPhase(
	current: SectionState,
	runId: number,
	phase: string,
): SectionState {
	if (current.status !== 'busy' || current.runId !== runId) return current
	return { ...current, phase }
}

export function appendSectionDelta(
	current: SectionState,
	runId: number,
	text: string,
): SectionState {
	if (current.status !== 'busy' || current.runId !== runId) return current
	return { ...current, markdown: current.markdown + text }
}

export function completeSection(current: SectionState, runId: number): SectionState {
	if (current.runId !== runId) return current
	const markdown = sectionMarkdown(current)
	if (!markdown.trim()) {
		return {
			status: 'error',
			runId,
			markdown: '',
			notice: 'The model returned an empty response.',
		}
	}
	return { status: 'done', runId, markdown }
}

export function stopSectionState(current: SectionState, runId: number): SectionState {
	if (current.runId !== runId) return current
	const markdown = sectionMarkdown(current)
	return {
		status: 'stopped',
		runId,
		markdown,
		notice: markdown.trim() ? 'Stopped early.' : 'Stopped.',
	}
}

export function failSectionState(
	current: SectionState,
	runId: number,
	message: string,
): SectionState {
	if (current.runId !== runId) return current
	const failedPhase = current.status === 'busy' ? normalizePhase(current.phase) : ''
	return {
		status: 'error',
		runId,
		markdown: sectionMarkdown(current),
		notice: message,
		...(failedPhase ? { failedPhase } : {}),
	}
}

function normalizePhase(phase: string): string {
	return phase
		.replace(/\s*\(\d+\/\d+\)/g, '')
		.replace(/\.\.\.(?:\s+\d+s)?$/i, '')
		.trim()
}

export function markSectionUnavailable(current: SectionState, notice: string | null): SectionState {
	return {
		status: 'unavailable',
		runId: current.runId,
		notice: notice?.trim() || DEFAULT_ARTICLE_NOTICE,
	}
}

export function invalidateRun(current: SectionState): SectionState {
	return { ...current, runId: current.runId + 1 }
}

export function sectionsFromCache(current: DigestSections, cached: CachedDigest): DigestSections {
	const article: SectionState = cached.article
		? {
				status: 'done',
				runId: current.article.runId + 1,
				markdown: cached.article,
			}
		: {
				status: 'unavailable',
				runId: current.article.runId + 1,
				notice: cached.articleNotice ?? DEFAULT_ARTICLE_NOTICE,
			}

	const discussion: SectionState = {
		status: 'done',
		runId: current.discussion.runId + 1,
		markdown: cached.discussion,
	}

	return { article, discussion }
}

export function sectionMarkdown(section: SectionState): string {
	switch (section.status) {
		case 'busy':
		case 'done':
		case 'stopped':
		case 'error':
			return section.markdown
		case 'idle':
		case 'unavailable':
			return ''
		default: {
			const exhaustive: never = section
			return exhaustive
		}
	}
}

export function sectionNotice(section: SectionState): string | null {
	switch (section.status) {
		case 'unavailable':
		case 'stopped':
		case 'error':
			return section.notice
		case 'idle':
		case 'busy':
		case 'done':
			return null
		default: {
			const exhaustive: never = section
			return exhaustive
		}
	}
}

export function sectionLabel(section: SectionState): {
	text: string
	isError: boolean
} {
	switch (section.status) {
		case 'idle':
		case 'done':
			return { text: '', isError: false }
		case 'busy':
			return { text: section.phase, isError: false }
		case 'unavailable':
			return { text: 'unavailable', isError: false }
		case 'stopped':
			return { text: 'stopped', isError: false }
		case 'error':
			return {
				text: section.failedPhase ? `failed (${section.failedPhase})` : 'failed',
				isError: true,
			}
		default: {
			const exhaustive: never = section
			return exhaustive
		}
	}
}

export function hasAnyDigestContent(sections: DigestSections): boolean {
	return SECTIONS.some((id) => sectionMarkdown(sections[id]).trim().length > 0)
}

export function buildCacheEntry(params: {
	sections: DigestSections
	storyId: string
	title?: string | undefined
	config: SafeConfig
	language: string
	now?: number | undefined
}): CachedDigest | null {
	const { article, discussion } = params.sections
	if (discussion.status !== 'done' || !discussion.markdown.trim()) return null

	const articleText = article.status === 'done' && article.markdown.trim() ? article.markdown : null
	const articleNotice = article.status === 'unavailable' ? article.notice : null
	if (!articleText && !articleNotice) return null

	const entry: CachedDigest = {
		article: articleText,
		articleNotice,
		discussion: discussion.markdown,
		createdAt: params.now ?? Date.now(),
		provider: params.config.provider,
		model: params.config.model,
		language: params.language,
		storyId: params.storyId,
	}
	if (params.title !== undefined) entry.title = params.title
	return entry
}
