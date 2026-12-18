import { extractArticle } from "../lib/article";
import { errorMessage } from "../lib/errors";
import { fetchArticleHtml } from "../lib/fetch-article";
import { buildPrompt } from "../lib/prompt";
import type { StoryThread } from "../lib/story";
import type { Story } from "../lib/types";
import { streamOverPort } from "./stream";

export interface GenerationSink {
  status(text: string): void;
  delta(text: string): void;
}

interface ArticleMaterial {
  text: string | null;
  source: "web" | "hn" | null;
  error: string | null;
}

async function loadArticle(story: Story, signal: AbortSignal): Promise<ArticleMaterial> {
  if (story.url) {
    try {
      const payload = await fetchArticleHtml(story.url, signal);
      const text = extractArticle(payload.html, payload.finalUrl).text.trim();
      if (text) return { text, source: "web", error: null };
      if (story.selfText) return { text: story.selfText, source: "hn", error: null };
      return {
        text: null,
        source: null,
        error: "No readable article text was found on the page.",
      };
    } catch (error) {
      if (signal.aborted) throw error;
      if (story.selfText) return { text: story.selfText, source: "hn", error: null };
      return { text: null, source: null, error: errorMessage(error) };
    }
  }

  if (story.selfText) return { text: story.selfText, source: "hn", error: null };
  return { text: null, source: null, error: null };
}

export async function runGeneration(
  thread: StoryThread,
  language: string,
  signal: AbortSignal,
  sink: GenerationSink,
): Promise<void> {
  const { story, thread: comments } = thread;

  sink.status("Reading the article…");
  const article = await loadArticle(story, signal);
  if (signal.aborted) throw abortError();

  const request = buildPrompt({
    story,
    language,
    article: article.text,
    articleSource: article.source,
    articleError: article.error,
    comments: comments.text || null,
    commentsError: null,
    includedComments: comments.included,
    totalComments: comments.total,
  });

  sink.status("Connecting to the model…");
  await streamOverPort(request, signal, (text) => sink.delta(text));
}

function abortError(): Error {
  const error = new Error("Stopped.");
  error.name = "AbortError";
  return error;
}
