import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchArticleHtml, isBlockedArticleHost } from "../src/lib/fetch-article";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isBlockedArticleHost", () => {
  it("blocks localhost, local domains, and single-label hostnames", () => {
    expect(isBlockedArticleHost("localhost")).toBe(true);
    expect(isBlockedArticleHost("LOCALHOST.")).toBe(true);
    expect(isBlockedArticleHost("app.localhost")).toBe(true);
    expect(isBlockedArticleHost("printer.local")).toBe(true);
    expect(isBlockedArticleHost("service.internal")).toBe(true);
    expect(isBlockedArticleHost("router.home.arpa")).toBe(true);
    expect(isBlockedArticleHost("box.lan")).toBe(true);
    expect(isBlockedArticleHost("intranet")).toBe(true);
    expect(isBlockedArticleHost("")).toBe(true);
  });

  it("blocks private, loopback, link-local, CGNAT, and reserved IPv4 addresses", () => {
    for (const ip of [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "224.0.0.1",
      "255.255.255.255",
    ]) {
      expect(isBlockedArticleHost(ip), ip).toBe(true);
    }
  });

  it("blocks private, loopback, link-local, and IPv4-mapped IPv6 addresses", () => {
    for (const ip of [
      "[::]",
      "[::1]",
      "[fc00::1]",
      "[fd12:3456::1]",
      "[fe80::1]",
      "[febf::1]",
      "[ff02::1]",
      "[::ffff:127.0.0.1]",
      "[::ffff:7f00:1]",
      "[::ffff:a9fe:a9fe]",
      "[::ffff:c0a8:101]",
    ]) {
      expect(isBlockedArticleHost(ip), ip).toBe(true);
    }
  });

  it("allows public domains and public IP addresses", () => {
    for (const host of [
      "example.com",
      "sub.domain.org",
      "1.1.1.1",
      "8.8.8.8",
      "172.15.0.1",
      "172.32.0.1",
      "100.63.255.255",
      "100.128.0.1",
      "[2606:4700:4700::1111]",
      "[::ffff:808:808]",
    ]) {
      expect(isBlockedArticleHost(host), host).toBe(false);
    }
  });
});

describe("fetchArticleHtml", () => {
  it("rejects private/loopback URLs (including obfuscated IPv4) before fetching", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    for (const url of [
      "http://localhost:8080/secret",
      "http://127.0.0.1/admin",
      "http://0x7f000001/admin",
      "http://2130706433/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]:3000/",
      "http://[::ffff:127.0.0.1]/",
    ]) {
      await expect(fetchArticleHtml(url)).rejects.toThrow(/Private or local network/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects URLs with embedded credentials before fetching", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(fetchArticleHtml("https://user:pass@example.com/article")).rejects.toThrow(
      /embedded credentials/,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects redirects that land on a private or loopback host", async () => {
    const response = new Response("<html><body>secret</body></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
    Object.defineProperty(response, "url", { value: "http://127.0.0.1:8080/internal" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response);

    await expect(fetchArticleHtml("https://example.com/redirect")).rejects.toThrow(
      /Private or local network/,
    );
  });
});
