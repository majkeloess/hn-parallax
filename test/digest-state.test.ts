import { describe, expect, it } from 'vitest'
import type { CachedDigest } from '#extension/cache'
import type { SafeConfig } from '#extension/settings'
import {
	DEFAULT_ARTICLE_NOTICE,
	appendSectionDelta,
	buildCacheEntry,
	completeSection,
	createInitialSections,
	failSectionState,
	hasAnyDigestContent,
	invalidateRun,
	markSectionUnavailable,
	sectionLabel,
	sectionMarkdown,
	sectionNotice,
	sectionsFromCache,
	startSection,
	stopSectionState,
	updateSectionPhase,
} from '../src/digest/state.ts'

const config: SafeConfig = {
	configured: true,
	hasKey: true,
	provider: 'openai',
	model: 'gpt-4.1-mini',
	language: 'English',
}

describe('digest section state machine', () => {
	it('streams deltas and completes a section', () => {
		const initial = createInitialSections()
		const started = startSection(initial.article, 'writing...')
		expect(started.status).toBe('busy')
		expect(started.runId).toBe(1)

		const retrying = updateSectionPhase(started, 1, 'retrying (1/2)...')
		expect(sectionLabel(retrying)).toEqual({
			text: 'retrying (1/2)...',
			isError: false,
		})

		const withDelta = appendSectionDelta(appendSectionDelta(retrying, 1, 'Hello '), 1, 'world.')
		const done = completeSection(withDelta, 1)
		expect(done).toEqual({ status: 'done', runId: 1, markdown: 'Hello world.' })
		expect(sectionLabel(done)).toEqual({ text: '', isError: false })
	})

	it('ignores stale deltas and completions from superseded runs', () => {
		const initial = createInitialSections()
		const run1 = startSection(initial.article, 'writing...')
		const run2 = startSection(run1, 'writing...')

		const ignored = appendSectionDelta(run2, run1.runId, 'stale chunk')
		expect(ignored).toBe(run2)
		expect(completeSection(run2, run1.runId)).toBe(run2)

		const invalidated = invalidateRun(run2)
		expect(appendSectionDelta(invalidated, run2.runId, 'late chunk')).toBe(invalidated)
	})

	it('marks an empty completion as an error', () => {
		const started = startSection(createInitialSections().article, 'writing...')
		const result = completeSection(started, started.runId)
		expect(result.status).toBe('error')
		expect(sectionNotice(result)).toContain('empty response')
		expect(sectionLabel(result)).toEqual({ text: 'failed', isError: true })
	})

	it('preserves partial text when stopped mid-stream or on error', () => {
		const started = startSection(createInitialSections().discussion, 'writing...')
		const partial = appendSectionDelta(started, started.runId, 'First point.')

		const stopped = stopSectionState(partial, started.runId)
		expect(stopped.status).toBe('stopped')
		expect(sectionMarkdown(stopped)).toBe('First point.')
		expect(sectionNotice(stopped)).toBe('Stopped early.')

		const stoppedEmpty = stopSectionState(started, started.runId)
		expect(sectionNotice(stoppedEmpty)).toBe('Stopped.')

		const failed = failSectionState(partial, started.runId, 'Network dropped.')
		expect(failed.status).toBe('error')
		expect(sectionMarkdown(failed)).toBe('First point.')
		expect(sectionNotice(failed)).toBe('Network dropped.')
		expect(sectionLabel(failed)).toEqual({ text: 'failed (writing)', isError: true })
	})

	it('records the exact normalized step when a section fails', () => {
		const initial = createInitialSections()

		const thinking = updateSectionPhase(
			startSection(initial.article, 'thinking...'),
			1,
			'thinking... 14s',
		)
		expect(sectionLabel(failSectionState(thinking, 1, 'Timeout'))).toEqual({
			text: 'failed (thinking)',
			isError: true,
		})

		const retrying = updateSectionPhase(
			startSection(initial.discussion, 'thinking...'),
			1,
			'retrying (1/2)...',
		)
		expect(sectionLabel(failSectionState(retrying, 1, 'Rate limited'))).toEqual({
			text: 'failed (retrying)',
			isError: true,
		})

		const reading = startSection(initial.article, 'reading article...')
		expect(sectionLabel(failSectionState(reading, 1, 'HTTP 500'))).toEqual({
			text: 'failed (reading article)',
			isError: true,
		})
	})

	it('restores sections from cached digests and checks cache eligibility', () => {
		const sections = createInitialSections()
		const cached: CachedDigest = {
			article: null,
			articleNotice: 'HTTP 403.',
			discussion: 'Commenters were skeptical.',
			createdAt: 1000,
			provider: 'anthropic',
			model: 'claude-sonnet-4',
			language: 'English',
		}

		const restored = sectionsFromCache(sections, cached)
		expect(restored.article.status).toBe('unavailable')
		expect(sectionNotice(restored.article)).toBe('HTTP 403.')
		expect(restored.discussion.status).toBe('done')
		expect(hasAnyDigestContent(restored)).toBe(true)

		const entry = buildCacheEntry({
			sections: restored,
			storyId: '42',
			title: 'A Story',
			config,
			language: 'English',
			now: 2000,
		})
		expect(entry).toEqual({
			article: null,
			articleNotice: 'HTTP 403.',
			discussion: 'Commenters were skeptical.',
			createdAt: 2000,
			provider: 'openai',
			model: 'gpt-4.1-mini',
			language: 'English',
			storyId: '42',
			title: 'A Story',
		})

		const incomplete = {
			article: markSectionUnavailable(sections.article, null),
			discussion: startSection(sections.discussion, 'writing...'),
		}
		expect(sectionNotice(incomplete.article)).toBe(DEFAULT_ARTICLE_NOTICE)
		expect(
			buildCacheEntry({
				sections: incomplete,
				storyId: '42',
				config,
				language: 'English',
			}),
		).toBeNull()
	})
})
