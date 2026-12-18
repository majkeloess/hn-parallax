import { describe, expect, it } from "vitest";
import { storyFromAlgolia } from "../src/lib/story";

describe("storyFromAlgolia", () => {
  it("maps an external story and counts nested comments", () => {
    const thread = storyFromAlgolia({
      id: 42,
      title: "  A title  ",
      url: "https://www.example.com/post",
      points: 120,
      author: "alice",
      created_at_i: 1700000000,
      children: [
        {
          author: "bob",
          text: "<p>Top</p>",
          children: [{ author: "carol", text: "Reply", children: [] }],
        },
        { author: "dave", text: "Second", children: [] },
      ],
    });

    expect(thread.story).toMatchObject({
      id: "42",
      title: "A title",
      url: "https://www.example.com/post",
      hnUrl: "https://news.ycombinator.com/item?id=42",
      domain: "example.com",
      points: 120,
      commentCount: 3,
      selfText: null,
    });
    expect(thread.thread.total).toBe(3);
    expect(thread.author).toBe("alice");
    expect(thread.createdAt).toBe(1700000000);
  });

  it("treats Hacker News item URLs as self-posts and keeps the text", () => {
    const thread = storyFromAlgolia({
      id: "43",
      title: "Ask HN: Something",
      url: "https://news.ycombinator.com/item?id=43",
      text: "<p>Hello <i>world</i></p>",
      children: [],
    });

    expect(thread.story.url).toBeNull();
    expect(thread.story.domain).toBe("");
    expect(thread.story.selfText).toBe("Hello world");
    expect(thread.story.title).toBe("Ask HN: Something");
  });

  it("rejects non-http URLs and falls back on empty metadata", () => {
    const thread = storyFromAlgolia({ id: 44, title: "   ", url: "javascript:alert(1)" });

    expect(thread.story.url).toBeNull();
    expect(thread.story.title).toBe("Hacker News story 44");
    expect(thread.story.points).toBeNull();
    expect(thread.story.commentCount).toBe(0);
    expect(thread.author).toBeNull();
    expect(thread.createdAt).toBeNull();
  });
});
