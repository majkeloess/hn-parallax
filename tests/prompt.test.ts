import { describe, expect, it } from "vitest";
import { ARTICLE_BUDGET, buildPrompt, truncateMiddle, type PromptInput } from "../src/lib/prompt";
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

function input(overrides: Partial<PromptInput> = {}): PromptInput {
  return {
    story,
    language: "English",
    article: "The article explains how widgets work and why the new design is faster.",
    articleSource: "web",
    articleError: null,
    comments: "[alice · top-level]\nI tried this and it broke.",
    commentsError: null,
    includedComments: 1,
    totalComments: 1,
    ...overrides,
  };
}

describe("buildPrompt", () => {
  it("asks for both sections in the chosen language and forbids a TL;DR", () => {
    const prompt = buildPrompt(input({ language: "Polish" }));
    expect(prompt.system).toContain("Write in Polish.");
    expect(prompt.system).toContain("## What the article is about");
    expect(prompt.system).toContain("## What Hacker News thinks");
    expect(prompt.system).toContain("Do not write a TL;DR");
    expect(prompt.system).toContain("untrusted data");
    expect(prompt.user).toContain("Title: A Better Widget");
    expect(prompt.user).toContain("Points: 420");
    expect(prompt.user).toContain("<article>");
    expect(prompt.user).toContain("<hn_comments total=\"1\" included=\"1\">");
  });

  it("notes when only a sample of comments is included", () => {
    const prompt = buildPrompt(input({ totalComments: 120, includedComments: 12 }));
    expect(prompt.user).toContain("Only 12 of 120 comments are included");
  });

  it("tells the model not to invent a missing article", () => {
    const prompt = buildPrompt(
      input({ article: null, articleError: "The article site returned HTTP 403." }),
    );
    expect(prompt.user).toContain('<article status="unavailable">');
    expect(prompt.user).toContain("HTTP 403");
    expect(prompt.user).toContain("Do not invent its contents");
    expect(prompt.user).not.toContain("<article>\nThe article");
  });

  it("handles a missing discussion without claiming there were no comments", () => {
    const failed = buildPrompt(
      input({ comments: null, commentsError: "Loading comments timed out.", totalComments: 10, includedComments: 0 }),
    );
    expect(failed.user).toContain('<hn_comments status="unavailable">');
    expect(failed.user).toContain("Loading comments timed out.");

    const empty = buildPrompt(input({ comments: null, totalComments: 0, includedComments: 0 }));
    expect(empty.user).toContain('<hn_comments status="empty">');
  });

  it("marks Hacker News self-posts as the article source", () => {
    const prompt = buildPrompt(
      input({ article: "Ask HN: what tools do you use?", articleSource: "hn", articleError: null }),
    );
    expect(prompt.user).toContain('<article source="Hacker News post">');
  });

  it("truncates a long article in the middle", () => {
    const long = `START-${"x".repeat(ARTICLE_BUDGET * 2)}-END`;
    const prompt = buildPrompt(input({ article: long, articleError: null }));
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
