import { flattenComments, type AlgoliaComment, type FlattenedComments } from "./comments";
import { htmlToText } from "./html";
import type { Story } from "./types";

export interface AlgoliaItem {
  id: number | string;
  title?: string | null;
  url?: string | null;
  text?: string | null;
  points?: number | null;
  author?: string | null;
  type?: string | null;
  created_at_i?: number | null;
  children?: AlgoliaComment[];
}

export interface StoryThread {
  story: Story;
  thread: FlattenedComments;
  author: string | null;
  createdAt: number | null;
}

export function storyFromAlgolia(item: AlgoliaItem): StoryThread {
  const rawUrl = item.url?.trim() ?? "";
  let url: string | null = null;

  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const isHnItem =
        /(^|\.)news\.ycombinator\.com$/i.test(parsed.hostname) && parsed.pathname === "/item";
      if (!isHnItem && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
        url = parsed.href;
      }
    } catch {
      url = null;
    }
  }

  const thread = flattenComments({ children: item.children ?? [] });
  const selfText = item.text ? htmlToText(item.text) : null;
  const id = String(item.id);

  const story: Story = {
    id,
    title: item.title?.trim() || `Hacker News story ${id}`,
    url,
    hnUrl: `https://news.ycombinator.com/item?id=${id}`,
    domain: url ? new URL(url).hostname.replace(/^www\./i, "") : "",
    points: typeof item.points === "number" ? item.points : null,
    commentCount: thread.total,
    selfText: selfText || null,
  };

  return {
    story,
    thread,
    author: item.author?.trim() || null,
    createdAt: typeof item.created_at_i === "number" ? item.created_at_i : null,
  };
}

export async function fetchStory(id: string, signal?: AbortSignal): Promise<StoryThread> {
  if (!/^\d+$/.test(id)) throw new Error("Invalid Hacker News story id.");

  let response: Response;
  try {
    response = await fetch(`https://hn.algolia.com/api/v1/items/${id}`, {
      signal,
      credentials: "omit",
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Could not reach Hacker News. Check your connection and try again.");
  }

  if (!response.ok) {
    throw new Error(`Hacker News returned HTTP ${response.status} for this story.`);
  }

  const item = (await response.json()) as AlgoliaItem;
  return storyFromAlgolia(item);
}
