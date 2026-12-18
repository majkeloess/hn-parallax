import { digestCacheKey, readDigest, writeDigest } from "../lib/cache";
import { errorMessage, isAbortError } from "../lib/errors";
import { LANGUAGES } from "../lib/languages";
import { renderMarkdown } from "../lib/markdown";
import { getSettings, safeConfig } from "../lib/settings";
import { fetchStory, type StoryThread } from "../lib/story";
import type { SafeConfig } from "../lib/types";
import { runGeneration, type GenerationSink } from "./generate";

const LAST_LANGUAGE_KEY = "lastLanguage";
const HN_URL = "https://news.ycombinator.com/";

type PageState = "loading" | "idle" | "busy" | "done" | "error";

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
  private readonly outputEl = byId<HTMLElement>("output");
  private readonly cacheNote = byId<HTMLSpanElement>("cache-note");

  private config: SafeConfig | null = null;
  private language = "English";
  private thread: StoryThread | null = null;
  private state: PageState = "loading";
  private controller: AbortController | null = null;
  private markdown = "";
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

    window.addEventListener("pagehide", () => this.controller?.abort());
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
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(placeholder());
    this.outputEl.hidden = true;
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
    this.state = "loading";
    this.syncControls();
    this.cancelScheduledRender();
    this.markdown = "";
    this.clearStatus();
    this.cacheNote.textContent = "";
    this.renderLoadingHeader();
    this.outputEl.hidden = true;
    this.outputEl.innerHTML = "";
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
    if (!this.thread) return;
    const token = ++this.viewToken;

    this.cancelScheduledRender();
    this.markdown = "";
    this.outputEl.hidden = true;
    this.outputEl.innerHTML = "";
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren();
    this.clearStatus();
    this.cacheNote.textContent = "";

    const config = this.config;
    if (!config?.configured) {
      this.state = "idle";
      this.renderSetup();
      this.syncControls();
      return;
    }

    const cached = await readDigest(digestCacheKey(this.storyId, config, this.language));
    if (token !== this.viewToken) return;

    if (cached) {
      this.markdown = cached.markdown;
      this.state = "done";
      this.renderOutput(false);
      this.cacheNote.textContent = `Cached ${relativeTime(cached.createdAt)}`;
      this.syncControls();
      return;
    }

    this.state = "idle";
    this.showEmptyState();
    this.syncControls();
  }

  private async generate(): Promise<void> {
    if (this.controller || !this.thread) return;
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
    const controller = new AbortController();
    this.controller = controller;
    this.cancelScheduledRender();
    this.markdown = "";
    this.state = "busy";
    this.outputEl.hidden = true;
    this.outputEl.innerHTML = "";
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(placeholder());
    this.cacheNote.textContent = "";
    this.setStatus("Reading the article…");
    this.syncControls();

    const sink: GenerationSink = {
      status: (text) => {
        if (this.controller === controller) this.setStatus(text);
      },
      delta: (text) => {
        if (this.controller !== controller) return;
        this.markdown += text;
        this.outputEl.hidden = false;
        this.emptyEl.hidden = true;
        this.scheduleRender();
      },
    };

    try {
      await runGeneration(thread, language, controller.signal, sink);
    } catch (error) {
      if (this.controller !== controller) return;
      this.controller = null;
      this.cancelScheduledRender();

      if (isAbortError(error)) {
        this.state = this.markdown ? "done" : "idle";
        this.syncControls();
        if (this.markdown) {
          this.renderOutput(false);
        } else {
          this.showEmptyState();
        }
        this.setStatus("Stopped.");
        return;
      }

      const message = errorMessage(error);
      this.state = "error";
      this.syncControls();
      if (this.markdown) {
        this.renderOutput(false);
        this.setStatus(message, true);
      } else {
        this.clearStatus();
        this.renderFailure(message);
      }
      return;
    }

    if (this.controller !== controller) return;
    this.controller = null;
    this.cancelScheduledRender();
    this.state = "done";
    this.clearStatus();
    this.renderOutput(false);
    this.syncControls();

    const noteToken = this.viewToken;
    try {
      await writeDigest(digestCacheKey(this.storyId, config, language), {
        markdown: this.markdown,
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

  private stop(): void {
    this.controller?.abort();
  }

  private async onLanguageChanged(): Promise<void> {
    if (this.controller) {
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

    if (!this.thread || this.state === "loading") return;
    await this.showContextState();
  }

  private async refreshConfig(): Promise<void> {
    const previous = this.config;
    try {
      this.config = safeConfig(await getSettings());
    } catch {
      return;
    }

    if (this.controller) return;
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
    this.generateBtn.disabled = busy || !this.thread || !this.config?.configured;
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
    this.markdown = "";
    this.clearStatus();
    this.cacheNote.textContent = "";
    this.outputEl.hidden = true;
    this.outputEl.innerHTML = "";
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
    this.markdown = "";
    this.clearStatus();
    this.cacheNote.textContent = "";
    this.hnLink.href = HN_URL;
    this.storyTitle.textContent = "HN Parallax";
    this.storyTitle.href = HN_URL;
    this.storyMeta.textContent = "";
    this.outputEl.hidden = true;
    this.outputEl.innerHTML = "";
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(
      el("h2", "", "Could not open HN Parallax"),
      el("p", "", message),
    );
    document.title = "HN Parallax";
    this.syncControls();
  }

  private showEmptyState(): void {
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(
      el("h2", "", "Understand the article and the thread"),
      el(
        "p",
        "",
        "Get a substantive explanation of what the piece argues and a synthesis of what Hacker News makes of it — not a TL;DR.",
      ),
      el("p", "muted", `Nothing generated for this story in ${this.language} yet.`),
    );
  }

  private renderSetup(): void {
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
    this.outputEl.hidden = true;
    this.outputEl.innerHTML = "";
    this.emptyEl.hidden = false;
    this.emptyEl.replaceChildren(
      el("h2", "", "Generation failed"),
      el("p", "", message),
      actionButton("Open settings", "btn primary", () => this.openSettings()),
    );
  }

  private clearStatus(): void {
    this.setStatus("");
  }

  private setStatus(text: string, isError = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("error", isError);
  }

  private scheduleRender(): void {
    if (this.renderTimer !== null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (this.controller) this.renderOutput(true);
    }, 60);
  }

  private cancelScheduledRender(): void {
    if (this.renderTimer === null) return;
    window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
  }

  private renderOutput(streaming: boolean): void {
    if (!this.markdown) {
      this.outputEl.hidden = true;
      return;
    }

    const cursor = streaming ? '<span class="cursor" aria-hidden="true"></span>' : "";
    this.outputEl.innerHTML = renderMarkdown(this.markdown) + cursor;

    for (const anchor of this.outputEl.querySelectorAll<HTMLAnchorElement>("a")) {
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

    this.outputEl.hidden = false;
    this.emptyEl.hidden = true;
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
