import { digestCacheKey, readDigest, writeDigest, type CachedDigest } from "../lib/cache";
import { errorMessage, isAbortError } from "../lib/errors";
import { LANGUAGES } from "../lib/languages";
import { renderMarkdown } from "../lib/markdown";
import type { GenerateRequest } from "../lib/protocol";
import { getSettings, safeConfig } from "../lib/settings";
import { fetchStory, type StoryThread } from "../lib/story";
import type { SafeConfig } from "../lib/types";
import { prepareGeneration, type GenerationPlan } from "./generate";
import { streamOverPort } from "./stream";

const LAST_LANGUAGE_KEY = "lastLanguage";
const HN_URL = "https://news.ycombinator.com/";
const DEFAULT_ARTICLE_NOTICE = "No article text was available for this story.";

type PageState = "loading" | "idle" | "busy" | "done" | "error";
type SectionId = "article" | "discussion";
type NoticeKind = "notice" | "error" | "muted";

const SECTION_IDS: readonly SectionId[] = ["article", "discussion"];

interface SectionEls {
  loading: HTMLElement;
  output: HTMLElement;
  notice: HTMLElement;
  state: HTMLElement;
}

interface SectionRun {
  markdown: string;
  error: string | null;
  aborted: boolean;
  finished: boolean;
}

interface GenerationRun {
  controller: AbortController;
  article: SectionRun;
  discussion: SectionRun;
  articleSkipped: boolean;
  articleNotice: string | null;
}

function emptySectionRun(): SectionRun {
  return { markdown: "", error: null, aborted: false, finished: false };
}

class DigestPage {
  private readonly storyId: string;

  private readonly hnLink = byId<HTMLAnchorElement>("hn-link");
  private readonly settingsBtn = byId<HTMLButtonElement>("settings");
  private readonly storyTitle = byId<HTMLAnchorElement>("story-title");
  private readonly storyMeta = byId<HTMLDivElement>("story-meta");
  private readonly languageInput = byId<HTMLInputElement>("language");
  private readonly languageList = byId<HTMLDataListElement>("language-options");
  private readonly generateBtn = byId<HTMLButtonElement>("generate");
  private readonly stopBtn = byId<HTMLButtonElement>("stop");
  private readonly statusEl = byId<HTMLParagraphElement>("status");
  private readonly emptyEl = byId<HTMLDivElement>("empty");
  private readonly digestEl = byId<HTMLDivElement>("digest");
  private readonly cacheNote = byId<HTMLSpanElement>("cache-note");

  private readonly sections: Record<SectionId, SectionEls> = {
    article: {
      loading: byId<HTMLDivElement>("article-loading"),
      output: byId<HTMLDivElement>("article-output"),
      notice: byId<HTMLDivElement>("article-notice"),
      state: byId<HTMLSpanElement>("article-state"),
    },
    discussion: {
      loading: byId<HTMLDivElement>("discussion-loading"),
      output: byId<HTMLDivElement>("discussion-output"),
      notice: byId<HTMLDivElement>("discussion-notice"),
      state: byId<HTMLSpanElement>("discussion-state"),
    },
  };

  private config: SafeConfig | null = null;
  private language = "English";
  private thread: StoryThread | null = null;
  private state: PageState = "loading";
  private run: GenerationRun | null = null;
  private renderTimer: number | null = null;
  private viewToken = 0;

  constructor() {
    const id = new URLSearchParams(location.search).get("id") ?? "";
    this.storyId = /^\d+$/.test(id) ? id : "";

    for (const language of LANGUAGES) {
      const option = document.createElement("option");
      option.value = language;
      this.languageList.append(option);
    }

    this.generateBtn.addEventListener("click", () => void this.generate());
    this.stopBtn.addEventListener("click", () => this.stop());
    this.settingsBtn.addEventListener("click", () => this.openSettings());

    this.languageInput.addEventListener("change", () => void this.onLanguageChanged());
    this.languageInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.languageInput.blur();
      } else if (event.key === "Escape") {
        this.languageInput.value = this.language;
        this.languageInput.blur();
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.settings) void this.refreshConfig();
    });

    window.addEventListener("pagehide", () => this.run?.controller.abort());
  }

  async init(): Promise<void> {
    if (!this.storyId) {
      this.showFatal(
        "This page needs a Hacker News story id. Open a story on Hacker News and click generate.",
      );
      return;
    }

    this.state = "loading";
    this.syncControls();
    this.renderLoadingHeader();
    this.clearStatus();
    this.hideDigest();
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(placeholder());
    this.cacheNote.textContent = "";

    try {
      const settings = await getSettings();
      this.config = safeConfig(settings);
      const stored = await chrome.storage.local.get(LAST_LANGUAGE_KEY);
      const saved =
        typeof stored[LAST_LANGUAGE_KEY] === "string" ? stored[LAST_LANGUAGE_KEY].trim() : "";
      this.language = saved || settings.language || "English";
      this.languageInput.value = this.language;
    } catch (error) {
      this.config = null;
      this.showFatal(errorMessage(error));
      return;
    }

    await this.loadStory();
  }

  private async loadStory(): Promise<void> {
    const token = ++this.viewToken;
    this.thread = null;
    this.run = null;
    this.state = "loading";
    this.syncControls();
    this.cancelScheduledRender();
    this.clearStatus();
    this.cacheNote.textContent = "";
    this.renderLoadingHeader();
    this.hideDigest();
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(placeholder());

    try {
      const thread = await fetchStory(this.storyId);
      if (token !== this.viewToken) return;
      this.thread = thread;
      this.renderStory(thread);
      await this.showContextState();
    } catch (error) {
      if (token !== this.viewToken) return;
      this.thread = null;
      this.state = "error";
      this.renderFailedStory(errorMessage(error));
      this.syncControls();
    }
  }

  private async showContextState(): Promise<void> {
    if (!this.thread || this.run) return;
    const token = ++this.viewToken;

    this.cancelScheduledRender();
    this.cacheNote.textContent = "";
    this.clearStatus();
    this.hideDigest();
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren();
    this.state = "loading";
    this.syncControls();

    const config = this.config;
    if (!config?.configured) {
      this.state = "idle";
      this.renderSetup();
      this.syncControls();
      return;
    }

    const storyId = this.storyId;
    const language = this.language;
    let cached: CachedDigest | null = null;
    try {
      cached = await readDigest(digestCacheKey(storyId, config, language));
    } catch {
      cached = null;
    }
    if (token !== this.viewToken) return;
    if (this.run) return;

    if (cached) {
      this.state = "done";
      this.renderCachedDigest(cached);
      this.cacheNote.textContent = `Cached ${relativeTime(cached.createdAt)}`;
      this.syncControls();
      return;
    }

    this.state = "idle";
    this.digestEl.hidden = true;
    this.showEmptyState();
    this.syncControls();
  }

  private async generate(): Promise<void> {
    if (this.run || this.state === "loading" || !this.thread) return;
    const token = ++this.viewToken;

    let config: SafeConfig;
    try {
      config = safeConfig(await getSettings());
      this.config = config;
    } catch (error) {
      this.setStatus(errorMessage(error), true);
      return;
    }
    if (token !== this.viewToken) return;
    if (!config.configured) {
      await this.showContextState();
      return;
    }

    const thread = this.thread;
    if (!thread) return;

    const language = this.language;
    const run: GenerationRun = {
      controller: new AbortController(),
      article: emptySectionRun(),
      discussion: emptySectionRun(),
      articleSkipped: false,
      articleNotice: null,
    };
    this.run = run;
    this.cancelScheduledRender();
    this.state = "busy";
    this.cacheNote.textContent = "";
    this.emptyEl.hidden = true;
    this.digestEl.hidden = false;
    for (const section of SECTION_IDS) {
      this.resetSection(section);
      this.sections[section].loading.hidden = false;
    }
    this.setSectionState("article", "reading article…");
    this.setSectionState("discussion", "waiting");
    this.setStatus("Reading the article…");
    this.syncControls();

    let plan: GenerationPlan;
    try {
      plan = await prepareGeneration(thread, language, run.controller.signal);
    } catch (error) {
      if (this.run !== run) return;
      this.run = null;
      this.cancelScheduledRender();
      if (isAbortError(error) || run.controller.signal.aborted) {
        this.state = "idle";
        this.hideDigest();
        this.showEmptyState();
        this.setStatus("Stopped.");
        this.syncControls();
        return;
      }
      this.state = "error";
      this.hideDigest();
      this.renderFailure(errorMessage(error));
      this.syncControls();
      return;
    }

    if (this.run !== run) return;

    run.articleSkipped = !plan.articleRequest;
    run.articleNotice = plan.articleNotice;

    if (plan.articleRequest) {
      this.setSectionState("article", "writing…");
    } else {
      this.showArticleUnavailable(plan.articleNotice ?? DEFAULT_ARTICLE_NOTICE);
    }
    this.setSectionState("discussion", "writing…");
    this.setStatus(
      plan.articleRequest
        ? `Writing both sections in ${language}…`
        : `Writing the discussion in ${language}…`,
    );

    const tasks: Promise<void>[] = [];
    if (plan.articleRequest) {
      tasks.push(this.streamSection("article", plan.articleRequest, run));
    }
    tasks.push(this.streamSection("discussion", plan.discussionRequest, run));
    await Promise.all(tasks);

    if (this.run !== run) return;
    this.run = null;
    this.cancelScheduledRender();

    const aborted = run.controller.signal.aborted;
    const errors = [run.article.error, run.discussion.error].filter((message): message is string =>
      Boolean(message),
    );
    const anyMarkdown = Boolean(run.article.markdown.trim() || run.discussion.markdown.trim());

    if (aborted) {
      this.setStatus("Stopped.");
      if (anyMarkdown) {
        this.state = "done";
        this.syncControls();
      } else {
        this.state = "idle";
        this.hideDigest();
        this.showEmptyState();
        this.syncControls();
      }
      return;
    }

    if (errors.length > 0) {
      this.state = "error";
      this.setStatus("Some sections could not be generated.", true);
      this.syncControls();
      return;
    }

    this.state = "done";
    this.clearStatus();
    this.syncControls();

    const noteToken = this.viewToken;
    try {
      await writeDigest(digestCacheKey(this.storyId, config, language), {
        article: run.article.markdown.trim() ? run.article.markdown : null,
        articleNotice: run.articleSkipped ? run.articleNotice : null,
        discussion: run.discussion.markdown,
        createdAt: Date.now(),
        provider: config.provider,
        model: config.model,
        language,
      });
      if (this.viewToken === noteToken && this.state === "done") {
        this.cacheNote.textContent = "Saved just now";
      }
    } catch {
      // Caching is best-effort.
    }
  }

  private async streamSection(
    section: SectionId,
    request: GenerateRequest,
    run: GenerationRun,
  ): Promise<void> {
    const state = run[section];
    try {
      await streamOverPort(request, run.controller.signal, (text) => {
        if (this.run !== run) return;
        state.markdown += text;
        this.scheduleRender(run);
      });
      if (!state.markdown.trim()) state.error = "The model returned an empty response.";
    } catch (error) {
      if (this.run !== run) return;
      if (isAbortError(error) || run.controller.signal.aborted) {
        state.aborted = true;
      } else {
        state.error = errorMessage(error);
      }
    } finally {
      state.finished = true;
    }

    if (this.run !== run) return;
    this.cancelScheduledRender();
    this.renderRun(run);
    this.finalizeSection(section, run);
  }

  private finalizeSection(section: SectionId, run: GenerationRun): void {
    if (section === "article" && run.articleSkipped) return;
    const state = run[section];

    if (state.markdown) {
      this.showSectionOutput(section, state.markdown, false);
      if (state.error) {
        this.setSectionState(section, "failed", true);
        this.setNotice(
          section,
          "error",
          "The rest of this section could not be generated.",
          state.error,
        );
      } else {
        this.setSectionState(section, "");
        this.clearNotice(section);
      }
      return;
    }

    const els = this.sections[section];
    els.output.hidden = true;
    els.output.innerHTML = "";
    els.loading.hidden = true;

    if (state.error) {
      this.setSectionState(section, "failed", true);
      this.setNotice(section, "error", "Could not generate this section.", state.error);
    } else if (state.aborted) {
      this.setSectionState(section, "");
      this.setNotice(section, "muted", "", "Stopped before this section was written.");
    } else {
      this.setSectionState(section, "failed", true);
      this.setNotice(
        section,
        "error",
        "Could not generate this section.",
        "The model returned an empty response.",
      );
    }
  }

  private stop(): void {
    this.run?.controller.abort();
  }

  private async onLanguageChanged(): Promise<void> {
    if (this.run || this.state === "busy") {
      this.languageInput.value = this.language;
      return;
    }

    const next = this.languageInput.value.trim();
    if (!next) {
      this.languageInput.value = this.language;
      return;
    }
    if (next === this.language) {
      this.languageInput.value = next;
      return;
    }

    this.language = next;
    this.languageInput.value = next;
    try {
      await chrome.storage.local.set({ [LAST_LANGUAGE_KEY]: next });
    } catch {
      // Remembering the language is best-effort.
    }

    if (!this.thread) return;
    await this.showContextState();
  }

  private async refreshConfig(): Promise<void> {
    const previous = this.config;
    try {
      this.config = safeConfig(await getSettings());
    } catch {
      return;
    }

    if (this.run) return;
    if (!this.thread) {
      this.syncControls();
      return;
    }

    if (!this.config.configured) {
      if (previous?.configured !== false || this.state !== "idle") {
        await this.showContextState();
      } else {
        this.renderSetup();
        this.syncControls();
      }
      return;
    }

    if (previous && !previous.configured) {
      await this.showContextState();
      return;
    }

    this.syncControls();
  }

  private syncControls(): void {
    const busy = this.state === "busy";
    const unavailable = busy || this.state === "loading";
    this.generateBtn.disabled = unavailable || !this.thread || !this.config?.configured;
    this.generateBtn.textContent = busy
      ? "Generating…"
      : this.state === "done"
        ? "Regenerate"
        : this.state === "error" && this.thread
          ? "Try again"
          : "Generate";
    this.languageInput.disabled = busy || !this.storyId;
    this.stopBtn.hidden = !busy;
  }

  private renderLoadingHeader(): void {
    const hnUrl = `https://news.ycombinator.com/item?id=${this.storyId}`;
    this.storyTitle.textContent = "Loading story…";
    this.storyTitle.href = hnUrl;
    this.hnLink.href = hnUrl;
    this.storyMeta.textContent = "Fetching the story and its discussion from Hacker News…";
    document.title = "Loading… — HN Parallax";
  }

  private renderStory(thread: StoryThread): void {
    const { story } = thread;
    this.storyTitle.textContent = story.title;
    this.storyTitle.href = story.url ?? story.hnUrl;
    this.hnLink.href = story.hnUrl;
    document.title = `${story.title} — HN Parallax`;
    this.renderStoryMeta(thread);
  }

  private renderStoryMeta(thread: StoryThread): void {
    const { story, thread: comments, author } = thread;
    const nodes: Node[] = [];
    const addPart = (text: string): void => {
      if (nodes.length > 0) nodes.push(document.createTextNode(" · "));
      nodes.push(document.createTextNode(text));
    };

    if (story.domain) addPart(story.domain);
    if (story.points != null) {
      addPart(`${story.points} ${story.points === 1 ? "point" : "points"}`);
    }
    if (author) addPart(`by ${author}`);
    if (comments.total > 0) {
      addPart(`${comments.total} ${comments.total === 1 ? "comment" : "comments"}`);
    } else {
      addPart("no comments yet");
    }

    nodes.push(document.createTextNode(" · "));
    nodes.push(externalLink(story.hnUrl, "Hacker News thread"));
    this.storyMeta.replaceChildren(...nodes);
  }

  private renderFailedStory(message: string): void {
    const hnUrl = `https://news.ycombinator.com/item?id=${this.storyId}`;
    this.storyTitle.textContent = `Hacker News story #${this.storyId}`;
    this.storyTitle.href = hnUrl;
    this.hnLink.href = hnUrl;
    this.storyMeta.replaceChildren(
      document.createTextNode("Could not load the story and discussion · "),
      externalLink(hnUrl, "Open on Hacker News"),
    );
    document.title = "Story unavailable — HN Parallax";

    this.cancelScheduledRender();
    this.clearStatus();
    this.cacheNote.textContent = "";
    this.hideDigest();
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(
      el("h2", "", "Could not load this story"),
      el("p", "", message),
      actionButton("Try again", "btn primary", () => void this.loadStory()),
    );
  }

  private showFatal(message: string): void {
    this.state = "error";
    this.thread = null;
    this.cancelScheduledRender();
    this.clearStatus();
    this.cacheNote.textContent = "";
    this.hnLink.href = HN_URL;
    this.storyTitle.textContent = "HN Parallax";
    this.storyTitle.href = HN_URL;
    this.storyMeta.textContent = "";
    this.hideDigest();
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(
      el("h2", "", "Could not open HN Parallax"),
      el("p", "", message),
    );
    document.title = "HN Parallax";
    this.syncControls();
  }

  private showEmptyState(): void {
    this.hideDigest();
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(
      el("h2", "", "Understand the article and the thread"),
      el(
        "p",
        "",
        "Two separate passes: one explains what the article says and why it matters; the other synthesizes what Hacker News makes of it. Not a TL;DR.",
      ),
      el("p", "muted", `Nothing generated for this story in ${this.language} yet.`),
    );
  }

  private renderSetup(): void {
    this.hideDigest();
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(
      el("h2", "", "Connect your AI provider"),
      el(
        "p",
        "",
        "Add an API key and choose a model in settings. Your key stays in this browser and is sent only to the provider you choose.",
      ),
      actionButton("Open settings", "btn primary", () => this.openSettings()),
    );
  }

  private renderFailure(message: string): void {
    this.hideDigest();
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(
      el("h2", "", "Generation failed"),
      el("p", "", message),
      actionButton("Try again", "btn primary", () => void this.generate()),
    );
  }

  private renderCachedDigest(cached: CachedDigest): void {
    for (const section of SECTION_IDS) this.resetSection(section);
    this.digestEl.hidden = false;
    this.emptyEl.hidden = true;

    if (cached.article) {
      this.showSectionOutput("article", cached.article, false);
    } else {
      this.showArticleUnavailable(cached.articleNotice ?? DEFAULT_ARTICLE_NOTICE);
    }

    this.showSectionOutput("discussion", cached.discussion, false);
  }

  private showArticleUnavailable(message: string): void {
    const els = this.sections.article;
    els.loading.hidden = true;
    els.output.hidden = true;
    els.output.innerHTML = "";
    els.state.textContent = "";
    els.state.classList.remove("error");

    const story = this.thread?.story;
    const link = story?.url
      ? { href: story.url, text: "Open the article" }
      : story
        ? { href: story.hnUrl, text: "Open on Hacker News" }
        : undefined;
    this.setNotice("article", "notice", "Article text unavailable.", message, link);
  }

  private showSectionOutput(section: SectionId, markdown: string, streaming: boolean): void {
    const els = this.sections[section];
    els.loading.hidden = true;
    this.clearNotice(section);
    els.output.hidden = false;
    this.renderMarkdownInto(els.output, markdown, streaming);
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

  private setNotice(
    section: SectionId,
    kind: NoticeKind,
    title: string,
    detail: string,
    link?: { href: string; text: string },
  ): void {
    const els = this.sections[section];
    els.loading.hidden = true;
    els.notice.hidden = false;
    els.notice.className = kind === "notice" ? "notice" : `notice ${kind}`;

    const nodes: Node[] = [];
    if (title) nodes.push(el("strong", "", title));
    if (detail) nodes.push(document.createTextNode(title ? ` ${detail}` : detail));
    if (link) {
      nodes.push(document.createTextNode(" "));
      nodes.push(externalLink(link.href, link.text));
    }
    els.notice.replaceChildren(...nodes);
  }

  private clearNotice(section: SectionId): void {
    const els = this.sections[section];
    els.notice.hidden = true;
    els.notice.className = "notice";
    els.notice.replaceChildren();
  }

  private resetSection(section: SectionId): void {
    const els = this.sections[section];
    els.loading.hidden = true;
    els.output.hidden = true;
    els.output.innerHTML = "";
    this.clearNotice(section);
    els.state.textContent = "";
    els.state.classList.remove("error");
  }

  private hideDigest(): void {
    this.digestEl.hidden = true;
    for (const section of SECTION_IDS) this.resetSection(section);
  }

  private setSectionState(section: SectionId, text: string, isError = false): void {
    const state = this.sections[section].state;
    state.textContent = text;
    state.classList.toggle("error", isError);
  }

  private clearStatus(): void {
    this.setStatus("");
  }

  private setStatus(text: string, isError = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("error", isError);
  }

  private scheduleRender(run: GenerationRun): void {
    if (this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (this.run !== run) return;
      this.renderRun(run);
    }, 60);
  }

  private cancelScheduledRender(): void {
    if (this.renderTimer === null) return;
    window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
  }

  private renderRun(run: GenerationRun): void {
    for (const section of SECTION_IDS) {
      const state = run[section];
      if (!state.markdown || state.finished) continue;
      const streaming = this.run === run && !state.error && !state.aborted;
      this.showSectionOutput(section, state.markdown, streaming);
    }
  }

  private openSettings(): void {
    void chrome.runtime.openOptionsPage();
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

function placeholder(): HTMLDivElement {
  const node = el("div", "placeholder");
  node.setAttribute("aria-hidden", "true");
  node.append(el("span"), el("span"), el("span"));
  return node;
}

function actionButton(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = el("button", className, label);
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

function relativeTime(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} d ago`;
}

void new DigestPage().init();
