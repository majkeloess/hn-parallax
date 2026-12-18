import { describe, expect, it } from "vitest";
import { extractDelta } from "../src/lib/providers";

describe("extractDelta", () => {
  it("reads OpenAI chat completion deltas", () => {
    expect(
      extractDelta("openai", JSON.stringify({ choices: [{ delta: { content: "Hello" } }] })),
    ).toBe("Hello");
    expect(extractDelta("openai", JSON.stringify({ choices: [{ delta: {} }] }))).toBe("");
    expect(extractDelta("openai", "not json")).toBe("");
  });

  it("throws on OpenAI stream errors", () => {
    expect(() =>
      extractDelta("openai", JSON.stringify({ error: { message: "bad model" } })),
    ).toThrow("bad model");
  });

  it("reads Anthropic text deltas and ignores lifecycle events", () => {
    expect(
      extractDelta(
        "anthropic",
        JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } }),
      ),
    ).toBe("Hi");
    expect(extractDelta("anthropic", JSON.stringify({ type: "message_start", message: {} }))).toBe("");
    expect(() =>
      extractDelta("anthropic", JSON.stringify({ type: "error", error: { message: "nope" } })),
    ).toThrow("nope");
  });

  it("reads Gemini candidate parts", () => {
    expect(
      extractDelta(
        "google",
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "A" }, { text: "B" }] } }],
        }),
      ),
    ).toBe("AB");
    expect(() =>
      extractDelta("google", JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } })),
    ).toThrow("SAFETY");
    expect(() =>
      extractDelta("google", JSON.stringify({ error: { message: "quota" } })),
    ).toThrow("quota");
  });
});
