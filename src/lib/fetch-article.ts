import type { ArticlePayload } from "./types";

const MAX_BYTES = 4_000_000;
const TIMEOUT_MS = 25_000;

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
  if (isHackerNewsItem(url)) {
    throw new Error("This is a Hacker News discussion, not an external article.");
  }

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  try {
    const response = await fetch(url.href, {
      redirect: "follow",
      credentials: "omit",
      signal: combined,
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
        "accept-language": "en;q=0.9,*;q=0.5",
      },
    });

    if (!response.ok) {
      throw new Error(`The article site returned HTTP ${response.status}.`);
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("application/pdf")) {
      throw new Error("The article is a PDF, which HN Parallax cannot read yet.");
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
      throw new Error("The article page is too large to analyze.");
    }

    const html = await readCapped(response, MAX_BYTES);
    if (!html.trim()) throw new Error("The article page was empty.");

    return { html, finalUrl: response.url || url.href, contentType };
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw new Error("The article took too long to load.");
    throw error;
  }
}

function isHackerNewsItem(url: URL): boolean {
  return /(^|\.)news\.ycombinator\.com$/i.test(url.hostname) && url.pathname === "/item";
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
