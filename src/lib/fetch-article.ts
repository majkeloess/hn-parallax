import type { ArticlePayload } from "./types";

const MAX_BYTES = 4_000_000;
const TIMEOUT_MS = 20_000;
const RETRY_DELAY_MS = 1_200;

export async function fetchArticleHtml(rawUrl: string, signal?: AbortSignal): Promise<ArticlePayload> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("The story URL is not valid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http and https pages can be read.");
  }
  if (url.username || url.password) {
    throw new Error("URLs with embedded credentials cannot be read.");
  }
  if (isBlockedArticleHost(url.hostname)) {
    throw new Error("Private or local network URLs cannot be read.");
  }
  if (isHackerNewsItem(url)) {
    throw new Error("This is a Hacker News discussion, not an external article.");
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await wait(RETRY_DELAY_MS, signal);
    try {
      return await fetchOnce(url, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
      if (!(error instanceof TransientFetchError)) throw error;
    }
  }
  throw lastError;
}

class TransientFetchError extends Error {}

async function fetchOnce(url: URL, signal?: AbortSignal): Promise<ArticlePayload> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await fetch(url.href, {
      redirect: "follow",
      credentials: "omit",
      signal: combined,
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
      },
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw new Error("The article took too long to load.");
    throw new TransientFetchError("Could not fetch the article page (network error or blocked).");
  }

  if (response.url) {
    let finalParsed: URL;
    try {
      finalParsed = new URL(response.url);
    } catch {
      throw new Error("The article redirected to an invalid URL.");
    }
    if (finalParsed.protocol !== "http:" && finalParsed.protocol !== "https:") {
      throw new Error("Only http and https pages can be read.");
    }
    if (finalParsed.username || finalParsed.password) {
      throw new Error("URLs with embedded credentials cannot be read.");
    }
    if (isBlockedArticleHost(finalParsed.hostname)) {
      throw new Error("Private or local network URLs cannot be read.");
    }
  }

  if (!response.ok) {
    const message = `The article site returned HTTP ${response.status}.`;
    if (response.status === 408 || response.status === 429 || response.status >= 500) {
      throw new TransientFetchError(message);
    }
    throw new Error(message);
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("application/pdf")) {
    throw new Error("The article is a PDF, which cannot be read.");
  }
  if (
    contentType &&
    !/text\/html|application\/xhtml\+xml|text\/plain|application\/xml|text\/xml/.test(contentType)
  ) {
    const label = contentType.split(";")[0] ?? contentType;
    throw new Error(`The article is not an HTML page (${label}).`);
  }

  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BYTES) {
    throw new Error("The article page is too large to read.");
  }

  const html = await readCapped(response, MAX_BYTES);
  if (!html.trim()) throw new Error("The article page was empty.");

  return { html, finalUrl: response.url || url.href, contentType };
}

export function isBlockedArticleHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!host) return true;

  if (host.startsWith("[") && host.endsWith("]")) {
    return isPrivateIpv6(host.slice(1, -1));
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".lan")
  ) {
    return true;
  }

  const ipv4 = parseIpv4(host);
  if (ipv4) return isPrivateIpv4(ipv4);

  // Single-label hostnames (e.g. "intranet", "metadata", "router") are local.
  if (!host.includes(".")) return true;

  return false;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return octets as [number, number, number, number];
}

function isPrivateIpv4([a, b]: [number, number, number, number]): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpv6(raw: string): boolean {
  const ip = raw.split("%", 1)[0]?.toLowerCase() ?? "";
  if (!ip || ip === "::" || ip === "::1") return true;

  // IPv4-mapped IPv6 (e.g. "::ffff:127.0.0.1" or WHATWG canonical "::ffff:7f00:1")
  const mappedPrefix = "::ffff:";
  if (ip.startsWith(mappedPrefix)) {
    const rest = ip.slice(mappedPrefix.length);
    const dotted = parseIpv4(rest);
    if (dotted) return isPrivateIpv4(dotted);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1]!, 16);
      const lo = Number.parseInt(hexMatch[2]!, 16);
      return isPrivateIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
    return true;
  }

  // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8), NAT64 (64:ff9b::)
  if (/^(fc|fd)[0-9a-f]{2}:/.test(ip)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return true;
  if (/^ff[0-9a-f]{2}:/.test(ip)) return true;
  if (ip.startsWith("64:ff9b:")) return true;

  return false;
}

function isHackerNewsItem(url: URL): boolean {
  return /(^|\.)news\.ycombinator\.com$/i.test(url.hostname) && url.pathname === "/item";
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    function done(): void {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    function onAbort(): void {
      clearTimeout(timer);
      reject(signal?.reason);
    }
  });
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      const remaining = maxBytes - total;
      if (remaining <= 0) break;

      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const charset = charsetFromContentType(response.headers.get("content-type")) ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(merged);
  } catch {
    return new TextDecoder("utf-8").decode(merged);
  }
}

function charsetFromContentType(value: string | null): string | null {
  if (!value) return null;
  const match = /charset=([^;]+)/i.exec(value);
  return match?.[1]?.trim().replace(/^["']|["']$/g, "") ?? null;
}
