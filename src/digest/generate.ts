import { extractArticle } from "../lib/article";
import { errorMessage } from "../lib/errors";
import { fetchArticleHtml } from "../lib/fetch-article";
import { buildArticlePrompt, buildDiscussionPrompt, type ArticleSource } from "../lib/prompt";
import type { GenerateRequest } from "../lib/protocol";
import type { StoryThread } from "../lib/story";
import type { Story } from "../lib/types";

export interface ArticleMaterial {
  text: string | null;
  source: ArticleSource | null;
  error: string | null;
}

export async function loadArticle(story: Story, signal: AbortSignal): Promise<ArticleMaterial> {
  if (story.url) {
    try {
      const payload = await fetchArticleHtml(story.url, signal);
      const text = extractArticle(payload.html, payload.finalUrl, payload.contentType).text.trim();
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

export function articleRequestFor(
  story: Story,
  article: ArticleMaterial,
  language: string,
): GenerateRequest | null {
  if (!article.text) return null;
  return buildArticlePrompt({
    story,
    language,
    article: article.text,
    articleSource: article.source ?? "web",
  });
}

export function discussionRequestFor(
  thread: StoryThread,
  article: ArticleMaterial | null,
  language: string,
): GenerateRequest {
  return buildDiscussionPrompt({
    story: thread.story,
    language,
    article: article?.text ?? null,
    articleSource: article?.source ?? null,
    articleError: article?.error ?? null,
    comments: thread.thread.text,
    includedComments: thread.thread.included,
    totalComments: thread.thread.total,
  });
}
