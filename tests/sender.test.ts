import { describe, expect, it } from "vitest";
import { isExtensionPageSender, isOpenDigestSender } from "../src/lib/sender";

const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
const EXT_ORIGIN = `chrome-extension://${EXT_ID}/`;

describe("isExtensionPageSender", () => {
  it("allows extension pages belonging to this extension", () => {
    expect(
      isExtensionPageSender({ id: EXT_ID, url: `${EXT_ORIGIN}options.html` }, EXT_ID, EXT_ORIGIN),
    ).toBe(true);
    expect(
      isExtensionPageSender({ id: EXT_ID, url: `${EXT_ORIGIN}digest.html?id=123` }, EXT_ID, EXT_ORIGIN),
    ).toBe(true);
  });

  it("rejects content scripts, other extensions, and missing metadata", () => {
    expect(
      isExtensionPageSender({ id: EXT_ID, url: "https://news.ycombinator.com/news" }, EXT_ID, EXT_ORIGIN),
    ).toBe(false);
    expect(
      isExtensionPageSender({ id: "other-extension", url: `${EXT_ORIGIN}options.html` }, EXT_ID, EXT_ORIGIN),
    ).toBe(false);
    expect(isExtensionPageSender({ id: EXT_ID }, EXT_ID, EXT_ORIGIN)).toBe(false);
    expect(isExtensionPageSender(undefined, EXT_ID, EXT_ORIGIN)).toBe(false);
  });
});

describe("isOpenDigestSender", () => {
  it("allows Hacker News content script and extension pages", () => {
    expect(
      isOpenDigestSender({ id: EXT_ID, url: "https://news.ycombinator.com/item?id=123" }, EXT_ID, EXT_ORIGIN),
    ).toBe(true);
    expect(
      isOpenDigestSender({ id: EXT_ID, url: `${EXT_ORIGIN}options.html` }, EXT_ID, EXT_ORIGIN),
    ).toBe(true);
  });

  it("rejects arbitrary websites and other extensions", () => {
    expect(
      isOpenDigestSender({ id: EXT_ID, url: "https://evil.example.com/" }, EXT_ID, EXT_ORIGIN),
    ).toBe(false);
    expect(
      isOpenDigestSender({ id: EXT_ID, url: "http://news.ycombinator.com/" }, EXT_ID, EXT_ORIGIN),
    ).toBe(false);
    expect(
      isOpenDigestSender(
        { id: "other-extension", url: "https://news.ycombinator.com/" },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(false);
  });
});
