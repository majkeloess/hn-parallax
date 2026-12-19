import { clearDigests, listDigests, removeDigest } from "./lib/cache";
import { errorMessage } from "./lib/errors";
import { LANGUAGES } from "./lib/languages";
import { sendRuntimeMessage } from "./lib/protocol";
import {
  getSettings,
  hasUsableKey,
  isConfigured,
  isValidBaseUrl,
  mergeSettings,
  saveSettings,
} from "./lib/settings";
import { relativeTime } from "./lib/time";
import type { ProviderId, Settings } from "./lib/types";

const PROVIDER_HINTS: Record<ProviderId, string> = {
  openai:
    "Works with OpenAI, OpenRouter, Groq, Together, Ollama, LM Studio, and any OpenAI-compatible API. Local servers do not need a key; leave it empty.",
  anthropic: "Uses the Anthropic Messages API. Create a key at console.anthropic.com.",
  google: "Uses the Google Gemini API. Create a key at aistudio.google.com.",
};

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const form = byId<HTMLFormElement>("settings");
const providerEl = byId<HTMLSelectElement>("provider");
const providerHint = byId<HTMLParagraphElement>("provider-hint");
const baseUrlField = byId<HTMLDivElement>("base-url-field");
const baseUrlEl = byId<HTMLInputElement>("base-url");
const apiKeyEl = byId<HTMLInputElement>("api-key");
const toggleKeyBtn = byId<HTMLButtonElement>("toggle-key");
const httpWarning = byId<HTMLParagraphElement>("http-warning");
const modelEl = byId<HTMLInputElement>("model");
const modelOptions = byId<HTMLDataListElement>("model-options");
const modelHint = byId<HTMLParagraphElement>("model-hint");
const loadModelsBtn = byId<HTMLButtonElement>("load-models");
const languageEl = byId<HTMLSelectElement>("language");
const saveStatus = byId<HTMLSpanElement>("save-status");
const clearCacheBtn = byId<HTMLButtonElement>("clear-cache");
const cacheStatus = byId<HTMLSpanElement>("cache-status");
const cacheList = byId<HTMLUListElement>("cache-list");

let saveTimer: number | null = null;

function fillDatalist(datalist: HTMLDataListElement, values: readonly string[]): void {
  datalist.replaceChildren();
  for (const value of values) {
    const option = document.createElement("option");
    option.value = value;
    datalist.append(option);
  }
}

function draftSettings(): Settings {
  return mergeSettings({
    provider: providerEl.value,
    apiKey: apiKeyEl.value,
    baseUrl: baseUrlEl.value,
    model: modelEl.value,
    language: languageEl.value,
  });
}

function applyProviderUi(): void {
  const provider = providerEl.value === "anthropic" || providerEl.value === "google" ? providerEl.value : "openai";
  baseUrlField.hidden = provider !== "openai";
  providerHint.textContent = PROVIDER_HINTS[provider];
  updateHttpWarning();
}

function updateHttpWarning(): void {
  const usesPlainHttp = /^http:\/\//i.test(baseUrlEl.value.trim());
  httpWarning.hidden = !(usesPlainHttp && apiKeyEl.value.trim().length > 0);
}

function showSave(text: string, isError: boolean): void {
  saveStatus.textContent = text;
  saveStatus.classList.toggle("error", isError);
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  if (!isError) {
    saveTimer = window.setTimeout(() => {
      if (saveStatus.textContent === text) saveStatus.textContent = "";
    }, 3000);
  }
}

function showModelHint(text: string, isError = false): void {
  modelHint.textContent = text;
  modelHint.classList.toggle("error", isError);
}

function validateSettings(settings: Settings): string | null {
  if (!settings.model) return "Enter a model name first.";
  if (!isConfigured(settings)) {
    if (!hasUsableKey(settings)) {
      return settings.provider === "openai"
        ? "Add an API key, or point the base URL at a local server that does not need one."
        : "Add an API key for this provider.";
    }
    return "Check the provider settings.";
  }
  if (settings.provider === "openai" && !isValidBaseUrl(settings.baseUrl)) {
    return "Enter a valid http(s) base URL.";
  }
  if (!settings.language) return "Choose a response language.";
  return null;
}

function validateForListing(settings: Settings): string | null {
  if (settings.provider === "openai") {
    return isValidBaseUrl(settings.baseUrl) ? null : "Enter a valid http(s) base URL before loading models.";
  }
  return settings.apiKey.trim() ? null : "Add an API key before loading models.";
}

async function refreshCacheList(): Promise<void> {
  try {
    const entries = await listDigests();
    cacheStatus.textContent =
      entries.length > 0
        ? `${entries.length} ${entries.length === 1 ? "digest" : "digests"} stored locally.`
        : "No cached digests.";
    cacheStatus.classList.remove("error");
    cacheList.replaceChildren();
    cacheList.hidden = entries.length === 0;

    for (const entry of entries) {
      const item = document.createElement("li");
      item.className = "cache-item";

      const title = document.createElement("a");
      const linkParams = new URLSearchParams({ id: entry.storyId, cached: entry.key });
      title.href = chrome.runtime.getURL(`digest.html?${linkParams.toString()}`);
      title.target = "_blank";
      title.rel = "noopener";
      title.textContent = entry.title ?? `Story ${entry.storyId}`;

      const meta = document.createElement("div");
      meta.className = "cache-meta";
      const details = [`cached ${relativeTime(entry.createdAt)}`];
      if (entry.language) details.push(entry.language);
      if (entry.model) details.push(entry.provider ? `${entry.provider} / ${entry.model}` : entry.model);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "link-btn";
      removeBtn.textContent = "remove";
      removeBtn.addEventListener("click", async () => {
        removeBtn.disabled = true;
        try {
          await removeDigest(entry.key);
          await refreshCacheList();
        } catch (error) {
          cacheStatus.textContent = errorMessage(error);
          cacheStatus.classList.add("error");
          removeBtn.disabled = false;
        }
      });

      meta.append(`${details.join(" | ")} | `, removeBtn);
      item.append(title, meta);
      cacheList.append(item);
    }
  } catch {
    cacheStatus.textContent = "";
    cacheList.replaceChildren();
    cacheList.hidden = true;
  }
}

function fillSelect(select: HTMLSelectElement, values: readonly string[]): void {
  select.replaceChildren();
  for (const value of values) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    select.append(option);
  }
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  if (![...select.options].some((o) => o.value === value)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    select.prepend(option);
  }
  select.value = value;
}

async function init(): Promise<void> {
  fillSelect(languageEl, LANGUAGES);

  try {
    const settings = await getSettings();
    providerEl.value = settings.provider;
    baseUrlEl.value = settings.baseUrl;
    apiKeyEl.value = settings.apiKey;
    modelEl.value = settings.model;
    setSelectValue(languageEl, settings.language);
  } catch (error) {
    showSave(errorMessage(error), true);
  }

  applyProviderUi();
  await refreshCacheList();
}

providerEl.addEventListener("change", applyProviderUi);
baseUrlEl.addEventListener("input", updateHttpWarning);
apiKeyEl.addEventListener("input", updateHttpWarning);

toggleKeyBtn.addEventListener("click", () => {
  const showing = apiKeyEl.type === "text";
  apiKeyEl.type = showing ? "password" : "text";
  toggleKeyBtn.textContent = showing ? "Show" : "Hide";
});

loadModelsBtn.addEventListener("click", async () => {
  const settings = draftSettings();
  const problem = validateForListing(settings);
  if (problem) {
    showModelHint(problem, true);
    return;
  }

  loadModelsBtn.disabled = true;
  showModelHint("Loading models…");
  try {
    const result = await sendRuntimeMessage<{ models: string[] }>({
      type: "list-models",
      settings,
    });
    fillDatalist(modelOptions, result.models);
    showModelHint(
      result.models.length > 0
        ? `${result.models.length} models loaded. Start typing in the model field to choose one.`
        : "No models were returned. You can type the model name manually.",
    );
  } catch (error) {
    showModelHint(errorMessage(error), true);
  } finally {
    loadModelsBtn.disabled = false;
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const settings = draftSettings();
  const problem = validateSettings(settings);
  if (problem) {
    showSave(problem, true);
    return;
  }

  try {
    await saveSettings(settings);
    providerEl.value = settings.provider;
    baseUrlEl.value = settings.baseUrl;
    apiKeyEl.value = settings.apiKey;
    modelEl.value = settings.model;
    setSelectValue(languageEl, settings.language);
    applyProviderUi();
    showSave("Saved.", false);
  } catch (error) {
    showSave(errorMessage(error), true);
  }
});

clearCacheBtn.addEventListener("click", async () => {
  if (!window.confirm("Delete all cached digests?")) return;
  clearCacheBtn.disabled = true;
  try {
    await clearDigests();
    await refreshCacheList();
    cacheStatus.classList.remove("error");
  } catch (error) {
    cacheStatus.textContent = errorMessage(error);
    cacheStatus.classList.add("error");
  } finally {
    clearCacheBtn.disabled = false;
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (Object.keys(changes).some((key) => key.startsWith("digest:"))) {
    void refreshCacheList();
  }
});

void init();
