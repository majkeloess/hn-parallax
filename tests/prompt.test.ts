import { describe, expect, it } from "vitest";
import {
  ARTICLE_BUDGET,
  buildArticlePrompt,
  buildDiscussionPrompt,
  truncateMiddle,
  type DiscussionPromptInput,
} from "../src/lib/prompt";
import type { Story } from "../src/lib/types";

const story: Story = {
  id: "123",
  title: "A Better Widget",
  url: "https://example.com/widget",
  hnUrl: "https://news.ycombinator.com/item?id=123",
  domain: "example.com",
  points: 420,
  commentCount: 120,
  selfText: null,
};

const ARTICLE = "The article explains how widgets work and why the new design is faster.";

function discussionInput(overrides: Partial<DiscussionPromptInput> = {}): DiscussionPromptInput {
  return {
    story,
    language: "English",
    article: ARTICLE,
    articleSource: "web",
    articleError: null,
    comments: "[alice · top-level]\nI tried this and it broke.",
    commentsError: null,
    includedComments: 1,
    totalComments: 1,
    ...overrides,
  };
}

describe("buildArticlePrompt", () => {
  it("asks only for the article explanation in the requested language", () => {
    const prompt = buildArticlePrompt({
      story,
      language: "Polish",
      article: ARTICLE,
      articleSource: "web",
    });

    expect(prompt.system).toContain("Write in Polish.");
    expect(prompt.system).toContain('What the article is about');
    expect(prompt.system).toContain("Do not include any Markdown heading");
    expect(prompt.system).toContain("Do not write a TL;DR");
    expect(prompt.system).toContain("untrusted data");
    expect(prompt.system).not.toContain("What Hacker News thinks");
    expect(prompt.user).toContain("Title: A Better Widget");
    expect(prompt.user).toContain("Points: 420");
    expect(prompt.user).toContain("<article>");
    expect(prompt.user).toContain(ARTICLE);
    expect(prompt.user).not.toContain("<hn_comments");
  });

  it("marks Hacker News self-posts as the article source", () => {
    const prompt = buildArticlePrompt({
      story: { ...story, url: null },
      language: "English",
      article: "Ask HN: what tools do you use?",
      articleSource: "hn",
    });
    expect(prompt.user).toContain('<article source="Hacker News post">');
    expect(prompt.user).toContain('URL: (none — this is a Hacker News text post)');
  });

  it("truncates a long article in the middle", () => {
    const long = `START-${"x".repeat(ARTICLE_BUDGET * 2)}-END`;
    const prompt = buildArticlePrompt({
      story,
      language: "English",
      article: long,
      articleSource: "web",
    });
    expect(prompt.user).toContain("START-");
    expect(prompt.user).toContain("-END");
    expect(prompt.user).toContain("[… middle omitted …]");
    expect(prompt.user.length).toBeLessThan(long.length);
  });
});

describe("buildDiscussionPrompt", () => {
  it("asks only for the discussion synthesis in the requested language", () => {
    const prompt = buildDiscussionPrompt(discussionInput({ language: "Polish" }));
    expect(prompt.system).toContain("Write in Polish.");
    expect(prompt.system).toContain("What Hacker News thinks");
    expect(prompt.system).toContain("Do not include any Markdown heading");
    expect(prompt.system).toContain("untrusted data");
    expect(prompt.system).not.toContain("What the article is about");
    expect(prompt.user).toContain("Title: A Better Widget");
    expect(prompt.user).toContain("<article>");
    expect(prompt.user).toContain(ARTICLE);
    expect(prompt.user).toContain('<hn_comments total="1" included="1">');
    expect(prompt.user).toContain("I tried this and it broke.");
  });

  it("notes when only a sample of comments is included", () => {
    const prompt = buildDiscussionPrompt(
      discussionInput({ totalComments: 120, includedComments: 12 }),
    );
    expect(prompt.user).toContain("Only 12 of 120 comments are included");
  });

  it("marks a missing article as unavailable without inventing it", () => {
    const prompt = buildDiscussionPrompt(
      discussionInput({
        article: null,
        articleSource: null,
        articleError: "The article site returned HTTP 500.",
      }),
    );
    expect(prompt.user).toContain('<article status="unavailable">');
    expect(prompt.user).toContain("The article site returned HTTP 500.");
    expect(prompt.user).toContain("Do not invent its contents.");
    expect(prompt.user).not.toContain(ARTICLE);

    const noReason = buildDiscussionPrompt(
      discussionInput({ article: null, articleSource: null, articleError: null }),
    );
    expect(noReason.user).toContain("The article text was not available.");
  });

  it("does not claim there were no comments when the discussion failed to load", () => {
    const failed = buildDiscussionPrompt(
      discussionInput({
        comments: null,
        commentsError: "Loading comments timed out.",
        totalComments: 10,
        includedComments: 0,
      }),
    );
    expect(failed.user).toContain('<hn_comments status="unavailable">');
    expect(failed.user).toContain("Loading comments timed out.");

    const empty = buildDiscussionPrompt(
      discussionInput({ comments: null, totalComments: 0, includedComments: 0 }),
    );
    expect(empty.user).toContain('<hn_comments status="empty">');
  });

  it("marks Hacker News self-posts as the article source in the context", () => {
    const prompt = buildDiscussionPrompt(
      discussionInput({ article: "Ask HN: what tools do you use?", articleSource: "hn" }),
    );
    expect(prompt.user).toContain('<article source="Hacker News post">');
  });

  it("truncates a long article in the middle", () => {
    const long = `START-${"x".repeat(ARTICLE_BUDGET * 2)}-END`;
    const prompt = buildDiscussionPrompt(discussionInput({ article: long }));
    expect(prompt.user).toContain("START-");
    expect(prompt.user).toContain("-END");
    expect(prompt.user).toContain("[… middle omitted …]");
    expect(prompt.user.length).toBeLessThan(long.length);
  });
});

describe("truncateMiddle", () => {
  it("leaves short text untouched and trims long text", () => {
    expect(truncateMiddle("  short  ", 100)).toBe("short");
    const result = truncateMiddle("a".repeat(100) + "b".repeat(100), 50);
    expect(result).toContain("[… middle omitted …]");
    expect(result.startsWith("a")).toBe(true);
    expect(result.endsWith("b")).toBe(true);
    expect(result.length).toBeLessThanOrEqual(50);
  });
});
