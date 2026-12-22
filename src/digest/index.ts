import { loadArticle, type ArticleResult } from '#article'
import {
	digestCacheKey,
	isDigestCacheKeyForStory,
	readDigest,
	relativeTime,
	writeDigest,
	type CachedDigest,
} from '#extension/cache'
import { errorMessage, isAbortError } from '#extension/errors'
import { MAX_STREAM_ATTEMPTS, type GenerateRequest } from '#extension/protocol'
import { LANGUAGES, getSettings, safeConfig, type SafeConfig } from '#extension/settings'
import { fetchStory, type StoryThread } from '#hn'
import { buildArticlePrompt, buildDiscussionPrompt, buildFollowUpPrompt } from '#llm/prompts'
import { retryTransient, streamCompletion } from '#llm/providers'
import { renderMarkdown } from './markdown.ts'
import {
	SECTIONS,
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
	type DigestSections,
	type SectionId,
} from './state.ts'

const LAST_LANGUAGE_KEY = 'lastLanguage'
const HN_URL = 'https://news.ycombinator.com/'
const DISCUSSION_ARTICLE_WAIT_MS = 3_000

type SectionEls = {
	state: HTMLElement
	retryBtn: HTMLButtonElement
	stopBtn: HTMLButtonElement
	output: HTMLElement
	notice: HTMLElement
}

class DigestPage {
	private readonly storyId: string

	private readonly hnLink = byId('hn-link', HTMLAnchorElement)
	private readonly settingsBtn = byId('settings', HTMLButtonElement)
	private readonly modelNote = byId('model-note', HTMLSpanElement)
	private readonly storyTitle = byId('story-title', HTMLAnchorElement)
	private readonly storyDomain = byId('story-domain', HTMLSpanElement)
	private readonly storyMeta = byId('story-meta', HTMLSpanElement)
	private readonly languageSelect = byId('language', HTMLSelectElement)
	private readonly regenerateBtn = byId('regenerate', HTMLButtonElement)
	private readonly stopBtn = byId('stop', HTMLButtonElement)
	private readonly copyPromptSep = byId('copy-prompt-sep', HTMLSpanElement)
	private readonly copyPromptBtn = byId('copy-prompt', HTMLButtonElement)
	private readonly statusEl = byId('status', HTMLDivElement)
	private readonly messageEl = byId('message', HTMLDivElement)
	private readonly digestEl = byId('digest', HTMLDivElement)
	private readonly cacheNote = byId('cache-note', HTMLSpanElement)

	private readonly sectionEls: Record<SectionId, SectionEls> = {
		article: {
			state: byId('article-state', HTMLSpanElement),
			retryBtn: byId('article-retry', HTMLButtonElement),
			stopBtn: byId('article-stop', HTMLButtonElement),
			output: byId('article-output', HTMLDivElement),
			notice: byId('article-notice', HTMLDivElement),
		},
		discussion: {
			state: byId('discussion-state', HTMLSpanElement),
			retryBtn: byId('discussion-retry', HTMLButtonElement),
			stopBtn: byId('discussion-stop', HTMLButtonElement),
			output: byId('discussion-output', HTMLDivElement),
			notice: byId('discussion-notice', HTMLDivElement),
		},
	}

	private sections: DigestSections = createInitialSections()
	private readonly controllers: Record<SectionId, AbortController | null> = {
		article: null,
		discussion: null,
	}

	private config: SafeConfig | null = null
	private language = 'English'
	private pendingCacheKey: string | null = null
	private thread: StoryThread | null = null
	private articleResult: ArticleResult | null = null
	private loadingStory = true
	private contextToken = 0
	private renderTimer: number | null = null
	private copyTimer: number | null = null
	private fetchController: AbortController | null = null

	constructor() {
		const params = new URLSearchParams(location.search)
		const id = params.get('id') ?? ''
		this.storyId = /^\d+$/.test(id) ? id : ''
		const cached = params.get('cached') ?? ''
		this.pendingCacheKey =
			this.storyId && isDigestCacheKeyForStory(cached, this.storyId) ? cached : null

		for (const lang of LANGUAGES) {
			const option = document.createElement('option')
			option.value = lang
			option.textContent = lang
			this.languageSelect.append(option)
		}

		this.settingsBtn.addEventListener('click', () => void chrome.runtime.openOptionsPage())
		this.regenerateBtn.addEventListener('click', () => void this.generateAll(true))
		this.stopBtn.addEventListener('click', () => this.stopAll())
		this.copyPromptBtn.addEventListener('click', () => void this.copyFollowUpPrompt())

		for (const sectionId of SECTIONS) {
			this.sectionEls[sectionId].retryBtn.addEventListener(
				'click',
				() => void this.retrySection(sectionId),
			)
			this.sectionEls[sectionId].stopBtn.addEventListener('click', () =>
				this.stopSection(sectionId),
			)
		}

		this.languageSelect.addEventListener('change', () => void this.onLanguageChanged())

		chrome.storage.onChanged.addListener((changes, area) => {
			if (area === 'local' && changes.settings) void this.onSettingsChanged()
		})

		window.addEventListener('pagehide', () => this.abortEverything())
	}

	async init(): Promise<void> {
		if (!this.storyId) {
			this.loadingStory = false
			this.showFatal('Missing Hacker News story id. Click generate on a story on Hacker News.')
			return
		}

		try {
			const settings = await getSettings()
			this.config = safeConfig(settings)
			const stored = await chrome.storage.local.get(LAST_LANGUAGE_KEY)
			const saved =
				typeof stored[LAST_LANGUAGE_KEY] === 'string' ? stored[LAST_LANGUAGE_KEY].trim() : ''
			this.language = saved || settings.language || 'English'
			this.setLanguageValue(this.language)
			this.renderModelNote()
		} catch (error) {
			this.loadingStory = false
			this.showFatal(errorMessage(error))
			return
		}

		await this.loadStory()
	}

	private async loadStory(): Promise<void> {
		const token = ++this.contextToken
		this.abortEverything()
		this.thread = null
		this.articleResult = null
		this.loadingStory = true
		this.digestEl.hidden = true
		this.hideMessage()
		this.clearStatus()
		this.cacheNote.textContent = ''
		this.renderLoadingHeader()
		this.syncGlobalControls()

		try {
			const thread = await fetchStory(this.storyId)
			if (token !== this.contextToken) return
			this.thread = thread
			this.loadingStory = false
			this.renderStoryHeader(thread)
			await this.openContext()
		} catch (error) {
			if (token !== this.contextToken) return
			this.loadingStory = false
			this.renderFailedStory(errorMessage(error))
			this.syncGlobalControls()
		}
	}

	private async openContext(): Promise<void> {
		if (!this.thread) return
		const token = ++this.contextToken
		this.abortEverything()
		this.clearStatus()
		this.hideMessage()
		this.cacheNote.textContent = ''

		const explicitKey = this.pendingCacheKey
		this.pendingCacheKey = null
		const config = this.config
		const cacheKey =
			explicitKey ??
			(config?.configured ? digestCacheKey(this.storyId, config, this.language) : null)

		let cached: CachedDigest | null = null
		if (cacheKey) {
			try {
				cached = await readDigest(cacheKey)
			} catch {
				cached = null
			}
		}
		if (token !== this.contextToken) return

		if (cached) {
			if (cached.language && cached.language !== this.language) {
				this.language = cached.language
				this.setLanguageValue(cached.language)
			}
			this.renderModelNote(cached)
			this.digestEl.hidden = false
			this.hideMessage()
			this.sections = sectionsFromCache(this.sections, cached)
			this.renderSection('article')
			this.renderSection('discussion')
			this.cacheNote.textContent = `cached ${relativeTime(cached.createdAt)}`
			this.syncGlobalControls()
			return
		}

		if (!config?.configured) {
			this.digestEl.hidden = true
			this.showSetup()
			this.syncGlobalControls()
			return
		}

		await this.generateAll(false)
	}

	private async generateAll(forceRefetch: boolean): Promise<void> {
		const thread = this.thread
		if (!thread || this.loadingStory) return
		const config = await this.refreshConfig()
		if (!config) return

		const token = ++this.contextToken
		this.abortEverything()
		this.hideMessage()
		this.clearStatus()
		this.cacheNote.textContent = ''
		this.digestEl.hidden = false

		for (const id of SECTIONS) {
			this.sections[id] = startSection(
				this.sections[id],
				id === 'article' ? 'reading article...' : 'waiting for article...',
			)
			this.renderSection(id)
		}
		this.syncGlobalControls()

		const articlePromise = this.ensureArticle(forceRefetch, token)
		const initialArticle = await waitForArticle(articlePromise, DISCUSSION_ARTICLE_WAIT_MS)
		if (token !== this.contextToken) return

		if (initialArticle.settled && !initialArticle.value) {
			for (const id of SECTIONS) {
				this.sections[id] = stopSectionState(this.sections[id], this.sections[id].runId)
				this.renderSection(id)
			}
			this.syncGlobalControls()
			return
		}

		const articleTask = (async () => {
			const article = initialArticle.settled ? initialArticle.value : await articlePromise
			if (token !== this.contextToken) return
			if (!article) {
				this.sections.article = stopSectionState(this.sections.article, this.sections.article.runId)
				this.renderSection('article')
				this.syncGlobalControls()
				return
			}
			if (article.kind === 'ready') {
				const articleReq = buildArticlePrompt({
					story: thread.story,
					language: this.language,
					article: article.text,
					articleSource: article.source,
				})
				await this.runStream('article', articleReq, config, this.language)
			} else {
				this.sections.article = markSectionUnavailable(this.sections.article, article.reason)
				this.renderSection('article')
				this.syncGlobalControls()
			}
		})()

		const discussionReq = buildDiscussionPrompt({
			story: thread.story,
			language: this.language,
			article: initialArticle.settled ? initialArticle.value : null,
			comments: thread.thread.text,
			includedComments: thread.thread.included,
			totalComments: thread.thread.total,
		})
		const discussionTask = this.runStream('discussion', discussionReq, config, this.language)
		this.syncGlobalControls()

		await Promise.all([articleTask, discussionTask])
	}

	private async retrySection(id: SectionId): Promise<void> {
		if (!this.thread || this.loadingStory) return
		const config = await this.refreshConfig()
		if (!config) return

		this.stopSection(id)
		this.hideMessage()
		this.clearStatus()
		this.digestEl.hidden = false

		const needsArticle = id === 'article' && this.articleResult?.kind !== 'ready'
		const started = startSection(
			this.sections[id],
			needsArticle ? 'reading article...' : 'thinking...',
		)
		this.sections[id] = started
		this.renderSection(id)
		this.syncGlobalControls()

		if (id === 'article') {
			if (this.articleResult?.kind !== 'ready') {
				const controller = new AbortController()
				this.controllers.article = controller
				try {
					const loaded = await loadArticle(this.thread.story, controller.signal)
					if (this.sections.article.runId !== started.runId) return
					this.articleResult = loaded
				} catch (error) {
					if (this.sections.article.runId !== started.runId) return
					this.controllers.article = null
					this.sections.article =
						isAbortError(error) || controller.signal.aborted
							? stopSectionState(this.sections.article, started.runId)
							: failSectionState(this.sections.article, started.runId, errorMessage(error))
					this.renderSection('article')
					this.syncGlobalControls()
					return
				}
			}

			if (this.articleResult.kind !== 'ready') {
				this.controllers.article = null
				this.sections.article = markSectionUnavailable(
					this.sections.article,
					this.articleResult.reason,
				)
				this.renderSection('article')
				this.syncGlobalControls()
				return
			}

			const articleReq = buildArticlePrompt({
				story: this.thread.story,
				language: this.language,
				article: this.articleResult.text,
				articleSource: this.articleResult.source,
			})
			await this.runStream('article', articleReq, config, this.language)
			return
		}

		const discussionReq = buildDiscussionPrompt({
			story: this.thread.story,
			language: this.language,
			article: this.articleResult,
			comments: this.thread.thread.text,
			includedComments: this.thread.thread.included,
			totalComments: this.thread.thread.total,
		})
		await this.runStream('discussion', discussionReq, config, this.language)
	}

	private async ensureArticle(forceRefetch: boolean, token: number): Promise<ArticleResult | null> {
		if (!this.thread) return null
		if (!forceRefetch && this.articleResult?.kind === 'ready') {
			return this.articleResult
		}

		const controller = new AbortController()
		this.fetchController = controller
		try {
			const loaded = await loadArticle(this.thread.story, controller.signal)
			if (this.fetchController === controller) this.fetchController = null
			if (token !== this.contextToken) return null
			this.articleResult = loaded
			return loaded
		} catch (error) {
			if (this.fetchController === controller) this.fetchController = null
			if (isAbortError(error) || controller.signal.aborted) return null
			const fallback: ArticleResult = {
				kind: 'unavailable',
				reason: errorMessage(error),
			}
			this.articleResult = fallback
			return fallback
		}
	}

	private async runStream(
		id: SectionId,
		request: GenerateRequest,
		config: SafeConfig,
		language: string,
	): Promise<void> {
		const started = startSection(this.sections[id], 'thinking...')
		const controller = new AbortController()
		this.controllers[id] = controller
		this.sections[id] = started
		this.renderSection(id)
		this.syncGlobalControls()

		const startedAt = Date.now()
		let receivedOutput = false
		let thinkingTimer: number | null = window.setInterval(() => {
			if (receivedOutput || this.sections[id].runId !== started.runId) {
				stopThinkingTimer()
				return
			}
			const elapsed = Math.floor((Date.now() - startedAt) / 1000)
			if (elapsed < 3) return
			const phase = `thinking... ${elapsed}s`
			const next = updateSectionPhase(this.sections[id], started.runId, phase)
			if (next === this.sections[id]) return
			this.sections[id] = next
			this.setSectionStateText(id, phase)
		}, 1000)

		const stopThinkingTimer = (): void => {
			if (thinkingTimer === null) return
			window.clearInterval(thinkingTimer)
			thinkingTimer = null
		}

		try {
			const settings = await getSettings()
			await retryTransient(
				(markOutput) =>
					streamCompletion({
						settings,
						system: request.system,
						user: request.user,
						signal: controller.signal,
						onDelta: (text) => {
							markOutput()
							if (!receivedOutput) {
								receivedOutput = true
								stopThinkingTimer()
								const writing = updateSectionPhase(this.sections[id], started.runId, 'writing...')
								if (writing !== this.sections[id]) {
									this.sections[id] = writing
									this.setSectionStateText(id, 'writing...')
								}
							}
							const next = appendSectionDelta(this.sections[id], started.runId, text)
							if (next === this.sections[id]) return
							this.sections[id] = next
							this.scheduleRender()
						},
					}),
				{
					signal: controller.signal,
					onRetry: ({ attempt }) => {
						stopThinkingTimer()
						const phase = `retrying (${attempt}/${MAX_STREAM_ATTEMPTS - 1})...`
						const next = updateSectionPhase(this.sections[id], started.runId, phase)
						if (next === this.sections[id]) return
						this.sections[id] = next
						this.setSectionStateText(id, phase)
					},
				},
			)

			if (this.sections[id].runId !== started.runId) return
			this.controllers[id] = null
			this.sections[id] = completeSection(this.sections[id], started.runId)
			this.renderSection(id)
		} catch (error) {
			if (this.sections[id].runId !== started.runId) return
			this.controllers[id] = null
			this.sections[id] =
				isAbortError(error) || controller.signal.aborted
					? stopSectionState(this.sections[id], started.runId)
					: failSectionState(this.sections[id], started.runId, errorMessage(error))
			this.renderSection(id)
		} finally {
			stopThinkingTimer()
		}

		this.syncGlobalControls()
		await this.maybeCache(config, language)
	}

	private async maybeCache(config: SafeConfig, language: string): Promise<void> {
		if (this.language !== language) return
		const entry = buildCacheEntry({
			sections: this.sections,
			storyId: this.storyId,
			title: this.thread?.story.title,
			config,
			language,
		})
		if (!entry) return

		const token = this.contextToken
		try {
			await writeDigest(digestCacheKey(this.storyId, config, language), entry)
			if (token === this.contextToken && !this.isBusy()) {
				this.cacheNote.textContent = 'saved just now'
			}
		} catch {
			// Caching is best-effort.
		}
	}

	private stopSection(id: SectionId): void {
		if (id === 'article') {
			this.fetchController?.abort()
			this.fetchController = null
		}
		const controller = this.controllers[id]
		this.controllers[id] = null
		controller?.abort()
	}

	private stopAll(): void {
		this.fetchController?.abort()
		this.fetchController = null
		for (const id of SECTIONS) this.stopSection(id)
	}

	private abortEverything(): void {
		this.cancelScheduledRender()
		this.resetCopyButton()
		this.stopAll()
		for (const id of SECTIONS) {
			this.sections[id] = invalidateRun(this.sections[id])
		}
	}

	private resetCopyButton(): void {
		if (this.copyTimer !== null) {
			window.clearTimeout(this.copyTimer)
			this.copyTimer = null
		}
		this.copyPromptBtn.textContent = 'copy for llm'
	}

	private async copyFollowUpPrompt(): Promise<void> {
		if (!this.thread || !hasAnyDigestContent(this.sections)) return
		const prompt = buildFollowUpPrompt({
			story: this.thread.story,
			author: this.thread.author,
			language: this.language,
			articleSummary: sectionMarkdown(this.sections.article).trim() || null,
			articleNotice: sectionNotice(this.sections.article),
			discussionSummary: sectionMarkdown(this.sections.discussion).trim() || null,
		})

		try {
			await navigator.clipboard.writeText(prompt)
			this.resetCopyButton()
			this.copyPromptBtn.textContent = 'copied!'
			this.copyTimer = window.setTimeout(() => {
				this.copyTimer = null
				this.copyPromptBtn.textContent = 'copy for llm'
			}, 2000)
		} catch (error) {
			this.setStatus(`Could not copy prompt: ${errorMessage(error)}`, true)
		}
	}

	private isBusy(): boolean {
		return (
			Boolean(this.fetchController) || SECTIONS.some((id) => this.sections[id].status === 'busy')
		)
	}

	private async refreshConfig(): Promise<SafeConfig | null> {
		try {
			const config = safeConfig(await getSettings())
			this.config = config
			this.renderModelNote()
			if (!config.configured) {
				this.digestEl.hidden = true
				this.showSetup()
				this.syncGlobalControls()
				return null
			}
			return config
		} catch (error) {
			this.setStatus(errorMessage(error), true)
			return null
		}
	}

	private setLanguageValue(value: string): void {
		const exists = [...this.languageSelect.options].some((o) => o.value === value)
		if (!exists) {
			const option = document.createElement('option')
			option.value = value
			option.textContent = value
			this.languageSelect.prepend(option)
		}
		this.languageSelect.value = value
	}

	private async onLanguageChanged(): Promise<void> {
		const next = this.languageSelect.value.trim()
		if (!next || next === this.language) return

		this.language = next
		try {
			await chrome.storage.local.set({ [LAST_LANGUAGE_KEY]: next })
		} catch {
			// Best-effort.
		}

		if (this.thread) await this.openContext()
	}

	private async onSettingsChanged(): Promise<void> {
		const prev = this.config
		try {
			this.config = safeConfig(await getSettings())
			this.renderModelNote()
		} catch {
			return
		}
		if (!this.thread || this.isBusy()) {
			this.syncGlobalControls()
			return
		}
		const changed =
			prev?.configured !== this.config.configured ||
			prev?.provider !== this.config.provider ||
			prev?.model !== this.config.model
		if (changed) await this.openContext()
	}

	private syncGlobalControls(): void {
		const busy = this.isBusy()
		const ready = !this.loadingStory && Boolean(this.thread) && Boolean(this.config?.configured)
		const canCopy =
			!this.loadingStory && Boolean(this.thread) && !busy && hasAnyDigestContent(this.sections)
		this.regenerateBtn.hidden = busy
		this.regenerateBtn.disabled = !ready
		this.stopBtn.hidden = !busy
		this.copyPromptSep.hidden = !canCopy
		this.copyPromptBtn.hidden = !canCopy
		this.languageSelect.disabled = !this.storyId || this.loadingStory
	}

	private renderModelNote(cached?: Pick<CachedDigest, 'provider' | 'model'>): void {
		const provider = cached?.provider || (this.config?.configured ? this.config.provider : '')
		const model = cached?.model || (this.config?.configured ? this.config.model : '')
		this.modelNote.textContent = provider && model ? `${provider} / ${model}` : model
	}

	private renderLoadingHeader(): void {
		const hnUrl = `https://news.ycombinator.com/item?id=${this.storyId}`
		this.storyTitle.textContent = 'Loading story...'
		this.storyTitle.href = hnUrl
		this.storyDomain.hidden = true
		this.hnLink.href = hnUrl
		this.storyMeta.textContent = 'fetching story and comments from Hacker News...'
		document.title = 'Loading... | HN Parallax'
	}

	private renderStoryHeader(thread: StoryThread): void {
		const { story, author, thread: comments } = thread
		this.storyTitle.textContent = story.title
		this.storyTitle.href = story.url ?? story.hnUrl
		this.hnLink.href = story.hnUrl
		document.title = `${story.title} | HN Parallax`

		if (story.domain) {
			this.storyDomain.textContent = `(${story.domain})`
			this.storyDomain.hidden = false
		} else {
			this.storyDomain.hidden = true
		}

		const parts: string[] = []
		if (story.points != null) {
			parts.push(`${story.points} ${story.points === 1 ? 'point' : 'points'}`)
		}
		if (author) parts.push(`by ${author}`)
		const commentsText =
			comments.total > 0
				? `${comments.total} ${comments.total === 1 ? 'comment' : 'comments'}`
				: '0 comments'

		const nodes: Node[] = []
		if (parts.length > 0) {
			nodes.push(document.createTextNode(`${parts.join(' ')} | `))
		}
		nodes.push(externalLink(story.hnUrl, commentsText))
		if (story.url) {
			nodes.push(document.createTextNode(' | '))
			nodes.push(externalLink(story.url, 'article'))
		}
		this.storyMeta.replaceChildren(...nodes)
	}

	private renderFailedStory(message: string): void {
		const hnUrl = `https://news.ycombinator.com/item?id=${this.storyId}`
		this.storyTitle.textContent = `Hacker News story #${this.storyId}`
		this.storyTitle.href = hnUrl
		this.storyDomain.hidden = true
		this.hnLink.href = hnUrl
		this.storyMeta.replaceChildren(externalLink(hnUrl, 'open on Hacker News'))
		document.title = 'Story unavailable | HN Parallax'

		this.digestEl.hidden = true
		this.showMessage([
			el('p', '', `Could not load this story: ${message}`),
			actionButton('Retry', () => void this.loadStory()),
		])
	}

	private showFatal(message: string): void {
		this.storyTitle.textContent = 'HN Parallax'
		this.storyTitle.href = HN_URL
		this.storyDomain.hidden = true
		this.hnLink.href = HN_URL
		this.storyMeta.textContent = ''
		this.digestEl.hidden = true
		this.showMessage([el('p', '', message)])
		this.syncGlobalControls()
	}

	private showSetup(): void {
		this.showMessage([
			el(
				'p',
				'',
				'Configure an AI provider and model in settings to generate explanations. Your API key stays in this browser.',
			),
			actionButton('Open settings', () => void chrome.runtime.openOptionsPage()),
		])
	}

	private renderSection(id: SectionId): void {
		const els = this.sectionEls[id]
		const section = this.sections[id]
		const busy = section.status === 'busy'
		const label = sectionLabel(section)
		const markdown = sectionMarkdown(section)
		const notice = sectionNotice(section)

		this.setSectionStateText(id, label.text, label.isError)
		els.stopBtn.hidden = !busy
		els.retryBtn.hidden = busy || section.status === 'idle'

		if (markdown) {
			els.output.hidden = false
			this.renderMarkdownInto(els.output, markdown, busy)
		} else {
			els.output.hidden = true
			els.output.innerHTML = ''
		}

		if (notice) {
			els.notice.hidden = false
			els.notice.className = section.status === 'error' ? 'section-notice error' : 'section-notice'
			const nodes: Node[] = [document.createTextNode(notice)]
			if (id === 'article' && this.thread?.story.url && section.status !== 'done') {
				nodes.push(document.createTextNode(' '))
				nodes.push(externalLink(this.thread.story.url, 'Open article'))
			}
			els.notice.replaceChildren(...nodes)
		} else {
			els.notice.hidden = true
			els.notice.replaceChildren()
		}
	}

	private setSectionStateText(id: SectionId, text: string, isError = false): void {
		const node = this.sectionEls[id].state
		node.textContent = text
		node.classList.toggle('error', isError)
	}

	private scheduleRender(): void {
		if (this.renderTimer !== null) return
		this.renderTimer = window.setTimeout(() => {
			this.renderTimer = null
			for (const id of SECTIONS) {
				const section = this.sections[id]
				if (section.status === 'busy' && section.markdown) {
					const els = this.sectionEls[id]
					els.output.hidden = false
					this.renderMarkdownInto(els.output, section.markdown, true)
				}
			}
		}, 60)
	}

	private cancelScheduledRender(): void {
		if (this.renderTimer === null) return
		window.clearTimeout(this.renderTimer)
		this.renderTimer = null
	}

	private renderMarkdownInto(target: HTMLElement, markdown: string, streaming: boolean): void {
		const cursor = streaming ? '<span class="cursor" aria-hidden="true"></span>' : ''
		target.innerHTML = renderMarkdown(markdown) + cursor

		for (const anchor of target.querySelectorAll<HTMLAnchorElement>('a')) {
			const href = anchor.getAttribute('href') ?? ''
			if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
				anchor.target = '_blank'
				anchor.rel = 'noopener noreferrer'
			} else {
				const parent = anchor.parentNode
				if (!parent) continue
				while (anchor.firstChild) parent.insertBefore(anchor.firstChild, anchor)
				anchor.remove()
			}
		}
	}

	private setStatus(text: string, isError = false): void {
		this.statusEl.textContent = text
		this.statusEl.hidden = !text
		this.statusEl.classList.toggle('error', isError)
	}

	private clearStatus(): void {
		this.setStatus('')
	}

	private showMessage(nodes: Node[]): void {
		this.messageEl.hidden = false
		this.messageEl.replaceChildren(...nodes)
	}

	private hideMessage(): void {
		this.messageEl.hidden = true
		this.messageEl.replaceChildren()
	}
}

function byId<T extends HTMLElement>(id: string, ctor: new () => T): T {
	const node = document.getElementById(id)
	if (!(node instanceof ctor)) throw new Error(`Missing element #${id}`)
	return node
}

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className = '',
	text = '',
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag)
	if (className) node.className = className
	if (text) node.textContent = text
	return node
}

function actionButton(label: string, onClick: () => void): HTMLButtonElement {
	const button = el('button', 'hn-btn', label)
	button.type = 'button'
	button.addEventListener('click', onClick)
	return button
}

function externalLink(href: string, text: string): HTMLAnchorElement {
	const link = el('a', '', text)
	link.href = href
	link.target = '_blank'
	link.rel = 'noopener noreferrer'
	return link
}

type ArticleWaitResult = { settled: true; value: ArticleResult | null } | { settled: false }

function waitForArticle(
	articlePromise: Promise<ArticleResult | null>,
	ms: number,
): Promise<ArticleWaitResult> {
	return new Promise((resolve) => {
		const timer = window.setTimeout(() => resolve({ settled: false }), ms)
		void articlePromise.then((value) => {
			window.clearTimeout(timer)
			resolve({ settled: true, value })
		})
	})
}

void new DigestPage().init()
