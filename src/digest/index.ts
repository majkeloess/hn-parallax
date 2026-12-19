import { digestCacheKey, isDigestCacheKeyForStory, readDigest, writeDigest, type CachedDigest } from "../lib/cache";
import { errorMessage, isAbortError } from "../lib/errors";
import { LANGUAGES } from "../lib/languages";
import { renderMarkdown } from "../lib/markdown";
import { buildFollowUpPrompt } from "../lib/prompt";
import type { GenerateRequest } from "../lib/protocol";
import { MAX_ATTEMPTS } from "../lib/retry";
import { getSettings, safeConfig } from "../lib/settings";
import { fetchStory, type StoryThread } from "../lib/story";
import { relativeTime } from "../lib/time";
import type { SafeConfig } from "../lib/types";
import {
  articleRequestFor,
  discussionRequestFor,
  loadArticle,
  type ArticleMaterial,
} from "./generate";
import { streamOverPort } from "./stream";

const LAST_LANGUAGE_KEY = "lastLanguage";
const HN_URL = "https://news.ycombinator.com/";
const DEFAULT_ARTICLE_NOTICE = "No article text was available for this story.";

type SectionId = "article" | "discussion";
type SectionStatus = "idle" | "busy" | "done" | "unavailable" | "error" | "stopped";

const SECTIONS: readonly SectionId[] = ["article", "discussion"];

interface SectionEls {
  state: HTMLElement;
  retryBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  output: HTMLElement;
  notice: HTMLElement;
}

interface SectionState {
  status: SectionStatus;
  markdown: string;
  notice: string | null;
  controller: AbortController | null;
  runId: number;
}

function emptySection(): SectionState {
  return { status: "idle", markdown: "", notice: null, controller: null, runId: 0 };
}

class DigestPage {
  private readonly storyId: string;

  private readonly hnLink = byId<HTMLAnchorElement>("hn-link");
  private readonly settingsBtn = byId<HTMLButtonElement>("settings");
  private readonly modelNote = byId<HTMLSpanElement>("model-note");
  private readonly storyTitle = byId<HTMLAnchorElement>("story-title");
  private readonly storyDomain = byId<HTMLSpanElement>("story-domain");
  private readonly storyMeta = byId<HTMLSpanElement>("story-meta");
  private readonly languageSelect = byId<HTMLSelectElement>("language");
  private readonly regenerateBtn = byId<HTMLButtonElement>("regenerate");
  private readonly stopBtn = byId<HTMLButtonElement>("stop");
  private readonly copyPromptSep = byId<HTMLSpanElement>("copy-prompt-sep");
  private readonly copyPromptBtn = byId<HTMLButtonElement>("copy-prompt");
  private readonly statusEl = byId<HTMLDivElement>("status");
  private readonly messageEl = byId<HTMLDivElement>("message");
  private readonly digestEl = byId<HTMLDivElement>("digest");
  private readonly cacheNote = byId<HTMLSpanElement>("cache-note");

  private readonly sectionEls: Record<SectionId, SectionEls> = {
    article: {
      state: byId<HTMLSpanElement>("article-state"),
      retryBtn: byId<HTMLButtonElement>("article-retry"),
      stopBtn: byId<HTMLButtonElement>("article-stop"),
      output: byId<HTMLDivElement>("article-output"),
      notice: byId<HTMLDivElement>("article-notice"),
    },
    discussion: {
      state: byId<HTMLSpanElement>("discussion-state"),
      retryBtn: byId<HTMLButtonElement>("discussion-retry"),
      stopBtn: byId<HTMLButtonElement>("discussion-stop"),
      output: byId<HTMLDivElement>("discussion-output"),
      notice: byId<HTMLDivElement>("discussion-notice"),
    },
  };

  private readonly state: Record<SectionId, SectionState> = {
    article: emptySection(),
    discussion: emptySection(),
  };

  private config: SafeConfig | null = null;
  private language = "English";
  private pendingCacheKey: string | null = null;
  private thread: StoryThread | null = null;
  private articleMaterial: ArticleMaterial | null = null;
  private loadingStory = true;
  private contextToken = 0;
  private renderTimer: number | null = null;
  private copyTimer: number | null = null;
  private fetchController: AbortController | null = null;

  constructor() {
    const params = new URLSearchParams(location.search);
    const id = params.get("id") ?? "";
    this.storyId = /^\d+$/.test(id) ? id : "";
    const cached = params.get("cached") ?? "";
    this.pendingCacheKey =
      this.storyId && isDigestCacheKeyForStory(cached, this.storyId) ? cached : null;

    for (const lang of LANGUAGES) {
      const option = document.createElement("option");
      option.value = lang;
      option.textContent = lang;
      this.languageSelect.append(option);
    }

    this.settingsBtn.addEventListener("click", () => void chrome.runtime.openOptionsPage());
    this.regenerateBtn.addEventListener("click", () => void this.generateAll(true));
    this.stopBtn.addEventListener("click", () => this.stopAll());
    this.copyPromptBtn.addEventListener("click", () => void this.copyFollowUpPrompt());

    for (const id of SECTIONS) {
      this.sectionEls[id].retryBtn.addEventListener("click", () => void this.retrySection(id));
      this.sectionEls[id].stopBtn.addEventListener("click", () => this.stopSection(id));
    }

    this.languageSelect.addEventListener("change", () => void this.onLanguageChanged());

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.settings) void this.onSettingsChanged();
    });

    window.addEventListener("pagehide", () => this.abortEverything());
  }

  async init(): Promise<void> {
    if (!this.storyId) {
      this.loadingStory = false;
      this.showFatal("Missing Hacker News story id. Click generate on a story on Hacker News.");
      return;
    }

    try {
      const settings = await getSettings();
      this.config = safeConfig(settings);
      const stored = await chrome.storage.local.get(LAST_LANGUAGE_KEY);
      const saved =
        typeof stored[LAST_LANGUAGE_KEY] === "string" ? stored[LAST_LANGUAGE_KEY].trim() : "";
      this.language = saved || settings.language || "English";
      this.setLanguageValue(this.language);
      this.renderModelNote();
    } catch (error) {
      this.loadingStory = false;
      this.showFatal(errorMessage(error));
      return;
    }

    await this.loadStory();
  }

  private async loadStory(): Promise<void> {
    const token = ++this.contextToken;
    this.abortEverything();
    this.thread = null;
    this.articleMaterial = null;
    this.loadingStory = true;
    this.digestEl.hidden = true;
    this.hideMessage();
    this.clearStatus();
    this.cacheNote.textContent = "";
    this.renderLoadingHeader();
    this.syncGlobalControls();

    try {
      const thread = await fetchStory(this.storyId);
      if (token !== this.contextToken) return;
      this.thread = thread;
      this.loadingStory = false;
      this.renderStoryHeader(thread);
      await this.openContext();
    } catch (error) {
      if (token !== this.contextToken) return;
      this.loadingStory = false;
      this.renderFailedStory(errorMessage(error));
      this.syncGlobalControls();
    }
  }

  private async openContext(): Promise<void> {
    if (!this.thread) return;
    const token = ++this.contextToken;
    this.abortEverything();
    this.clearStatus();
    this.hideMessage();
    this.cacheNote.textContent = "";

    const explicitKey = this.pendingCacheKey;
    this.pendingCacheKey = null;
    const config = this.config;
    const cacheKey =
      explicitKey ?? (config?.configured ? digestCacheKey(this.storyId, config, this.language) : null);

    let cached: CachedDigest | null = null;
    if (cacheKey) {
      try {
        cached = await readDigest(cacheKey);
      } catch {
        cached = null;
      }
    }
    if (token !== this.contextToken) return;

    if (cached) {
      if (cached.language && cached.language !== this.language) {
        this.language = cached.language;
        this.setLanguageValue(cached.language);
      }
      this.renderModelNote(cached);
      this.renderCachedDigest(cached);
      this.cacheNote.textContent = `cached ${relativeTime(cached.createdAt)}`;
      this.syncGlobalControls();
      return;
    }

    if (!config?.configured) {
      this.digestEl.hidden = true;
      this.showSetup();
      this.syncGlobalControls();
      return;
    }

    // No cached digest yet: start generating immediately.
    await this.generateAll(false);
  }

  private async generateAll(forceRefetch: boolean): Promise<void> {
    if (!this.thread || this.loadingStory) return;
    const config = await this.refreshConfig();
    if (!config) return;

    const token = ++this.contextToken;
    this.abortEverything();
    this.hideMessage();
    this.clearStatus();
    this.cacheNote.textContent = "";
    this.digestEl.hidden = false;

    for (const id of SECTIONS) {
      this.state[id] = { ...emptySection(), status: "busy", runId: this.state[id].runId + 1 };
      this.renderSection(id, id === "article" ? "reading article..." : "waiting...");
    }
    this.syncGlobalControls();

    const article = await this.ensureArticle(forceRefetch, token);
    if (token !== this.contextToken) return;
    if (!article) {
      // Aborted during article fetch.
      for (const id of SECTIONS) {
        this.state[id].status = "stopped";
        this.state[id].notice = "Stopped.";
        this.renderSection(id, "stopped");
      }
      this.syncGlobalControls();
      return;
    }

    const articleReq = articleRequestFor(this.thread.story, article, this.language);
    const discussionReq = discussionRequestFor(this.thread, article, this.language);

    const tasks: Promise<void>[] = [];
    if (articleReq) {
      tasks.push(this.runStream("article", articleReq, config, this.language));
    } else {
      this.state.article.status = "unavailable";
      this.state.article.notice = article.error?.trim() || DEFAULT_ARTICLE_NOTICE;
      this.renderSection("article", "unavailable");
    }
    tasks.push(this.runStream("discussion", discussionReq, config, this.language));
    this.syncGlobalControls();

    await Promise.all(tasks);
  }

  private async retrySection(id: SectionId): Promise<void> {
    if (!this.thread || this.loadingStory) return;
    const config = await this.refreshConfig();
    if (!config) return;

    this.stopSection(id);
    this.hideMessage();
    this.clearStatus();
    this.digestEl.hidden = false;

    const section = this.state[id];
    const runId = ++section.runId;
    section.status = "busy";
    section.markdown = "";
    section.notice = null;
    this.renderSection(id, id === "article" && !this.articleMaterial?.text ? "reading article..." : "writing...");
    this.syncGlobalControls();

    if (id === "article") {
      // Re-fetch when article text was missing or failed previously.
      if (!this.articleMaterial?.text) {
        const controller = new AbortController();
        section.controller = controller;
        try {
          const loaded = await loadArticle(this.thread.story, controller.signal);
          if (section.runId !== runId) return;
          this.articleMaterial = loaded;
        } catch (error) {
          if (section.runId !== runId) return;
          section.controller = null;
          if (isAbortError(error) || controller.signal.aborted) {
            section.status = "stopped";
            section.notice = "Stopped.";
            this.renderSection("article", "stopped");
          } else {
            section.status = "error";
            section.notice = errorMessage(error);
            this.renderSection("article", "failed", true);
          }
          this.syncGlobalControls();
          return;
        }
      }

      const req = articleRequestFor(this.thread.story, this.articleMaterial, this.language);
      if (!req) {
        section.controller = null;
        section.status = "unavailable";
        section.notice = this.articleMaterial.error?.trim() || DEFAULT_ARTICLE_NOTICE;
        this.renderSection("article", "unavailable");
        this.syncGlobalControls();
        return;
      }
      await this.runStream("article", req, config, this.language);
      return;
    }

    const req = discussionRequestFor(this.thread, this.articleMaterial, this.language);
    await this.runStream("discussion", req, config, this.language);
  }

  private async ensureArticle(
    forceRefetch: boolean,
    token: number,
  ): Promise<ArticleMaterial | null> {
    if (!this.thread) return null;
    if (!forceRefetch && this.articleMaterial?.text) return this.articleMaterial;

    const controller = new AbortController();
    this.fetchController = controller;
    try {
      const material = await loadArticle(this.thread.story, controller.signal);
      if (this.fetchController === controller) this.fetchController = null;
      if (token !== this.contextToken) return null;
      this.articleMaterial = material;
      return material;
    } catch (error) {
      if (this.fetchController === controller) this.fetchController = null;
      if (isAbortError(error) || controller.signal.aborted) return null;
      const fallback: ArticleMaterial = { text: null, source: null, error: errorMessage(error) };
      this.articleMaterial = fallback;
      return fallback;
    }
  }

  private async runStream(
    id: SectionId,
    request: GenerateRequest,
    config: SafeConfig,
    language: string,
  ): Promise<void> {
    const section = this.state[id];
    const runId = ++section.runId;
    const controller = new AbortController();
    section.controller = controller;
    section.status = "busy";
    section.markdown = "";
    section.notice = null;
    this.renderSection(id, "writing...");
    this.syncGlobalControls();

    try {
      await streamOverPort(request, controller.signal, {
        onDelta: (text) => {
          if (section.runId !== runId) return;
          section.markdown += text;
          this.scheduleRender();
        },
        onRetry: (attempt) => {
          if (section.runId !== runId) return;
          this.setSectionStateText(id, `retrying (${attempt}/${MAX_ATTEMPTS - 1})...`);
        },
      });

      if (section.runId !== runId) return;
      section.controller = null;
      if (!section.markdown.trim()) {
        section.status = "error";
        section.notice = "The model returned an empty response.";
        this.renderSection(id, "failed", true);
      } else {
        section.status = "done";
        section.notice = null;
        this.renderSection(id, "");
      }
    } catch (error) {
      if (section.runId !== runId) return;
      section.controller = null;
      if (isAbortError(error) || controller.signal.aborted) {
        section.status = "stopped";
        section.notice = section.markdown.trim() ? "Stopped early." : "Stopped.";
        this.renderSection(id, "stopped");
      } else {
        section.status = "error";
        section.notice = errorMessage(error);
        this.renderSection(id, "failed", true);
      }
    }

    this.syncGlobalControls();
    await this.maybeCache(config, language);
  }

  private async maybeCache(config: SafeConfig, language: string): Promise<void> {
    if (this.language !== language) return;
    const { article, discussion } = this.state;
    const articleOk =
      (article.status === "done" && Boolean(article.markdown.trim())) ||
      article.status === "unavailable";
    const discussionOk = discussion.status === "done" && Boolean(discussion.markdown.trim());
    if (!articleOk || !discussionOk) return;

    const token = this.contextToken;
    try {
      await writeDigest(digestCacheKey(this.storyId, config, language), {
        article: article.status === "done" ? article.markdown : null,
        articleNotice: article.status === "unavailable" ? article.notice : null,
        discussion: discussion.markdown,
        createdAt: Date.now(),
        provider: config.provider,
        model: config.model,
        language,
        storyId: this.storyId,
        title: this.thread?.story.title,
      });
      if (token === this.contextToken && !this.isBusy()) {
        this.cacheNote.textContent = "saved just now";
      }
    } catch {
      // Caching is best-effort.
    }
  }

  private stopSection(id: SectionId): void {
    const controller = this.state[id].controller;
    this.state[id].controller = null;
    controller?.abort();
  }

  private stopAll(): void {
    this.fetchController?.abort();
    this.fetchController = null;
    for (const id of SECTIONS) this.stopSection(id);
  }

  private abortEverything(): void {
    this.cancelScheduledRender();
    this.resetCopyButton();
    this.stopAll();
    for (const id of SECTIONS) {
      this.state[id].runId++;
    }
  }

  private hasDigestContent(): boolean {
    return SECTIONS.some((id) => this.state[id].markdown.trim().length > 0);
  }

  private resetCopyButton(): void {
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    this.copyPromptBtn.textContent = "copy for llm";
  }

  private async copyFollowUpPrompt(): Promise<void> {
    if (!this.thread || !this.hasDigestContent()) return;
    const prompt = buildFollowUpPrompt({
      story: this.thread.story,
      author: this.thread.author,
      language: this.language,
      articleSummary: this.state.article.markdown.trim() || null,
      articleNotice: this.state.article.notice,
      discussionSummary: this.state.discussion.markdown.trim() || null,
    });

    try {
      await navigator.clipboard.writeText(prompt);
      this.resetCopyButton();
      this.copyPromptBtn.textContent = "copied!";
      this.copyTimer = window.setTimeout(() => {
        this.copyTimer = null;
        this.copyPromptBtn.textContent = "copy for llm";
      }, 2000);
    } catch (error) {
      this.setStatus(`Could not copy prompt: ${errorMessage(error)}`, true);
    }
  }

  private isBusy(): boolean {
    return Boolean(this.fetchController) || SECTIONS.some((id) => this.state[id].status === "busy");
  }

  private async refreshConfig(): Promise<SafeConfig | null> {
    try {
      const config = safeConfig(await getSettings());
      this.config = config;
      this.renderModelNote();
      if (!config.configured) {
        this.digestEl.hidden = true;
        this.showSetup();
        this.syncGlobalControls();
        return null;
      }
      return config;
    } catch (error) {
      this.setStatus(errorMessage(error), true);
      return null;
    }
  }

  private setLanguageValue(value: string): void {
    const exists = [...this.languageSelect.options].some((o) => o.value === value);
    if (!exists) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      this.languageSelect.prepend(option);
    }
    this.languageSelect.value = value;
  }

  private async onLanguageChanged(): Promise<void> {
    const next = this.languageSelect.value.trim();
    if (!next || next === this.language) return;

    this.language = next;
    try {
      await chrome.storage.local.set({ [LAST_LANGUAGE_KEY]: next });
    } catch {
      // Best-effort.
    }

    if (this.thread) await this.openContext();
  }

  private async onSettingsChanged(): Promise<void> {
    const prev = this.config;
    try {
      this.config = safeConfig(await getSettings());
      this.renderModelNote();
    } catch {
      return;
    }
    if (!this.thread || this.isBusy()) {
      this.syncGlobalControls();
      return;
    }
    const changed =
      prev?.configured !== this.config.configured ||
      prev?.provider !== this.config.provider ||
      prev?.model !== this.config.model;
    if (changed) await this.openContext();
  }

  private syncGlobalControls(): void {
    const busy = this.isBusy();
    const ready = !this.loadingStory && Boolean(this.thread) && Boolean(this.config?.configured);
    const canCopy = !this.loadingStory && Boolean(this.thread) && !busy && this.hasDigestContent();
    this.regenerateBtn.hidden = busy;
    this.regenerateBtn.disabled = !ready;
    this.stopBtn.hidden = !busy;
    this.copyPromptSep.hidden = !canCopy;
    this.copyPromptBtn.hidden = !canCopy;
    this.languageSelect.disabled = !this.storyId || this.loadingStory;
  }

  private renderModelNote(cached?: Pick<CachedDigest, "provider" | "model">): void {
    const provider = cached?.provider || (this.config?.configured ? this.config.provider : "");
    const model = cached?.model || (this.config?.configured ? this.config.model : "");
    this.modelNote.textContent = provider && model ? `${provider} / ${model}` : model;
  }

  private renderLoadingHeader(): void {
    const hnUrl = `https://news.ycombinator.com/item?id=${this.storyId}`;
    this.storyTitle.textContent = "Loading story...";
    this.storyTitle.href = hnUrl;
    this.storyDomain.hidden = true;
    this.hnLink.href = hnUrl;
    this.storyMeta.textContent = "fetching story and comments from Hacker News...";
    document.title = "Loading... | HN Parallax";
  }

  private renderStoryHeader(thread: StoryThread): void {
    const { story, author, thread: comments } = thread;
    this.storyTitle.textContent = story.title;
    this.storyTitle.href = story.url ?? story.hnUrl;
    this.hnLink.href = story.hnUrl;
    document.title = `${story.title} | HN Parallax`;

    if (story.domain) {
      this.storyDomain.textContent = `(${story.domain})`;
      this.storyDomain.hidden = false;
    } else {
      this.storyDomain.hidden = true;
    }

    const parts: string[] = [];
    if (story.points != null) parts.push(`${story.points} ${story.points === 1 ? "point" : "points"}`);
    if (author) parts.push(`by ${author}`);
    const commentsText =
      comments.total > 0
        ? `${comments.total} ${comments.total === 1 ? "comment" : "comments"}`
        : "0 comments";

    const nodes: Node[] = [];
    if (parts.length > 0) nodes.push(document.createTextNode(`${parts.join(" ")} | `));
    nodes.push(externalLink(story.hnUrl, commentsText));
    if (story.url) {
      nodes.push(document.createTextNode(" | "));
      nodes.push(externalLink(story.url, "article"));
    }
    this.storyMeta.replaceChildren(...nodes);
  }

  private renderFailedStory(message: string): void {
    const hnUrl = `https://news.ycombinator.com/item?id=${this.storyId}`;
    this.storyTitle.textContent = `Hacker News story #${this.storyId}`;
    this.storyTitle.href = hnUrl;
    this.storyDomain.hidden = true;
    this.hnLink.href = hnUrl;
    this.storyMeta.replaceChildren(externalLink(hnUrl, "open on Hacker News"));
    document.title = "Story unavailable | HN Parallax";

    this.digestEl.hidden = true;
    this.showMessage([
      el("p", "", `Could not load this story: ${message}`),
      actionButton("Retry", () => void this.loadStory()),
    ]);
  }

  private showFatal(message: string): void {
    this.storyTitle.textContent = "HN Parallax";
    this.storyTitle.href = HN_URL;
    this.storyDomain.hidden = true;
    this.hnLink.href = HN_URL;
    this.storyMeta.textContent = "";
    this.digestEl.hidden = true;
    this.showMessage([el("p", "", message)]);
    this.syncGlobalControls();
  }

  private showSetup(): void {
    this.showMessage([
      el(
        "p",
        "",
        "Configure an AI provider and model in settings to generate explanations. Your API key stays in this browser.",
      ),
      actionButton("Open settings", () => void chrome.runtime.openOptionsPage()),
    ]);
  }

  private renderCachedDigest(cached: CachedDigest): void {
    this.digestEl.hidden = false;
    this.hideMessage();

    if (cached.article) {
      this.state.article = {
        ...emptySection(),
        status: "done",
        markdown: cached.article,
        runId: this.state.article.runId + 1,
      };
      this.renderSection("article", "");
    } else {
      this.state.article = {
        ...emptySection(),
        status: "unavailable",
        notice: cached.articleNotice ?? DEFAULT_ARTICLE_NOTICE,
        runId: this.state.article.runId + 1,
      };
      this.renderSection("article", "unavailable");
    }

    this.state.discussion = {
      ...emptySection(),
      status: "done",
      markdown: cached.discussion,
      runId: this.state.discussion.runId + 1,
    };
    this.renderSection("discussion", "");
  }

  private renderSection(id: SectionId, statusLabel: string, isError = false): void {
    const els = this.sectionEls[id];
    const section = this.state[id];
    const busy = section.status === "busy";

    this.setSectionStateText(id, statusLabel, isError);
    els.stopBtn.hidden = !busy;
    els.retryBtn.hidden = busy || section.status === "idle";

    if (section.markdown) {
      els.output.hidden = false;
      this.renderMarkdownInto(els.output, section.markdown, busy);
    } else {
      els.output.hidden = true;
      els.output.innerHTML = "";
    }

    if (section.notice) {
      els.notice.hidden = false;
      els.notice.className = section.status === "error" ? "section-notice error" : "section-notice";
      const nodes: Node[] = [document.createTextNode(section.notice)];
      if (id === "article" && this.thread?.story.url && section.status !== "done") {
        nodes.push(document.createTextNode(" "));
        nodes.push(externalLink(this.thread.story.url, "Open article"));
      }
      els.notice.replaceChildren(...nodes);
    } else {
      els.notice.hidden = true;
      els.notice.replaceChildren();
    }
  }

  private setSectionStateText(id: SectionId, text: string, isError = false): void {
    const node = this.sectionEls[id].state;
    node.textContent = text;
    node.classList.toggle("error", isError);
  }

  private scheduleRender(): void {
    if (this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      for (const id of SECTIONS) {
        const section = this.state[id];
        if (section.status === "busy" && section.markdown) {
          const els = this.sectionEls[id];
          els.output.hidden = false;
          this.renderMarkdownInto(els.output, section.markdown, true);
        }
      }
    }, 60);
  }

  private cancelScheduledRender(): void {
    if (this.renderTimer === null) return;
    window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
  }

  private renderMarkdownInto(target: HTMLElement, markdown: string, streaming: boolean): void {
    const cursor = streaming ? '<span class="cursor" aria-hidden="true"></span>' : "";
    target.innerHTML = renderMarkdown(markdown) + cursor;

    for (const anchor of target.querySelectorAll<HTMLAnchorElement>("a")) {
      const href = anchor.getAttribute("href") ?? "";
      if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
      } else {
        const parent = anchor.parentNode;
        if (!parent) continue;
        while (anchor.firstChild) parent.insertBefore(anchor.firstChild, anchor);
        anchor.remove();
      }
    }
  }

  private setStatus(text: string, isError = false): void {
    this.statusEl.textContent = text;
    this.statusEl.hidden = !text;
    this.statusEl.classList.toggle("error", isError);
  }

  private clearStatus(): void {
    this.setStatus("");
  }

  private showMessage(nodes: Node[]): void {
    this.messageEl.hidden = false;
    this.messageEl.replaceChildren(...nodes);
  }

  private hideMessage(): void {
    this.messageEl.hidden = true;
    this.messageEl.replaceChildren();
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function actionButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = el("button", "hn-btn", label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

function externalLink(href: string, text: string): HTMLAnchorElement {
  const link = el("a", "", text);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

void new DigestPage().init();
