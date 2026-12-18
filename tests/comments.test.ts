import { describe, expect, it } from "vitest";
import { countComments, flattenComments } from "../src/lib/comments";
import { htmlToText } from "../src/lib/html";

describe("htmlToText", () => {
  it("turns paragraphs and code into readable text", () => {
    expect(htmlToText("<p>Hello <i>world</i></p><p>Second<br>line</p>")).toBe(
      "Hello world\n\nSecond\nline",
    );
  });

  it("decodes named, decimal and hex entities", () => {
    expect(htmlToText("&#34;quoted&#34; &amp; &#x27;single&#x27; &mdash; done")).toBe(
      '"quoted" & \'single\' — done',
    );
  });
});

const tree = {
  children: [
    {
      author: "alice",
      text: "<p>First top-level</p>",
      children: [
        { author: "bob", text: "Reply to alice", children: [] },
        {
          author: "carol",
          text: "Second reply to alice",
          children: [{ author: "dave", text: "Deep reply", children: [] }],
        },
      ],
    },
    {
      author: "erin",
      text: "Second top-level",
      children: [{ author: "frank", text: "Reply to erin", children: [] }],
    },
  ],
};

describe("flattenComments", () => {
  it("counts every comment including replies", () => {
    expect(countComments(tree)).toBe(6);
  });

  it("visits all top-level comments before replies", () => {
    const result = flattenComments(tree);
    expect(result.total).toBe(6);
    expect(result.included).toBe(6);
    const first = result.text.indexOf("First top-level");
    const second = result.text.indexOf("Second top-level");
    const firstReply = result.text.indexOf("Reply to alice");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(firstReply).toBeGreaterThan(second);
    expect(result.text).toContain("[alice · top-level]");
    expect(result.text).toContain("[bob · reply, depth 1]");
    expect(result.text).toContain("[dave · reply, depth 2]");
  });

  it("stops at the character budget", () => {
    const result = flattenComments(tree, 120);
    expect(result.included).toBeLessThan(6);
    expect(result.total).toBe(6);
    expect(result.text.length).toBeLessThanOrEqual(130);
  });

  it("truncates very long comments", () => {
    const long = "word ".repeat(2000);
    const result = flattenComments({ children: [{ author: "a", text: long, children: [] }] });
    expect(result.included).toBe(1);
    expect(result.text.length).toBeLessThan(2600);
    expect(result.text.endsWith("…")).toBe(true);
  });

  it("skips comments with no text", () => {
    const result = flattenComments({
      children: [
        { author: "ghost", text: "", children: [] },
        { author: "real", text: "Actual words", children: [] },
      ],
    });
    expect(result.included).toBe(1);
    expect(result.total).toBe(2);
    expect(result.text).toContain("Actual words");
  });
});
