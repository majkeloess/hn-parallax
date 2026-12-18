import { extractArticle } from "../lib/article";
import { errorMessage } from "../lib/errors";
import { fetchArticleHtml } from "../lib/fetch-article";
import { buildArticlePrompt, buildDiscussionPrompt } from "../lib/prompt";
import type { GenerateRequest } from "../lib/protocol";
import type { StoryThread } from "../lib/story";
import type { Story } from "../lib/types";

export interface ArticleMaterial {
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

export interface GenerationPlan {
  /** Null when the article could not be read; the article model is skipped. */
  articleRequest: GenerateRequest | null;
  articleNotice: string | null;
  discussionRequest: GenerateRequest;
}

/**
 * Fetches the article material and builds the two independent requests:
 * one focused on the article, one focused on the Hacker News discussion.
 * The article text is included in both so the discussion pass can judge corrections.
 */
export async function prepareGeneration(
  thread: StoryThread,
  language: string,
  signal: AbortSignal,
): Promise<GenerationPlan> {
  const { story, thread: comments } = thread;

  const article = await loadArticle(story, signal);
  if (signal.aborted) throw abortError();

  const articleRequest = article.text
    ? buildArticlePrompt({
        story,
        language,
        article: article.text,
        articleSource: article.source ?? "web",
      })
    : null;

  const articleNotice = articleRequest
    ? null
    : article.error?.trim() || "No article text was available for this story.";

  const discussionRequest = buildDiscussionPrompt({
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

  return { articleRequest, articleNotice, discussionRequest };
}

function abortError(): Error {
  const error = new Error("Stopped.");
  error.name = "AbortError";
  return error;
}
