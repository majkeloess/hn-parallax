import { Readability } from "@mozilla/readability";

export interface ExtractedArticle {
  text: string;
  title: string | null;
  byline: string | null;
}

const MIN_READABLE = 500;
const MAX_TEXT = 250_000;

export function extractArticle(
  html: string,
  finalUrl: string,
  contentType = "",
): ExtractedArticle {
  if (contentType.toLowerCase().startsWith("text/plain")) {
    return { text: normalize(html).slice(0, MAX_TEXT), title: null, byline: null };
  }

  let title: string | null = null;
  let byline: string | null = null;
  let text = "";

  try {
    const doc = parseDocument(html, finalUrl);
    const reader = new Readability(doc, { charThreshold: 250 });
    const article = reader.parse();
    title = article?.title?.trim() || null;
    byline = article?.byline?.trim() || null;
    text = normalize(article?.textContent ?? "");
  } catch {
    text = "";
  }

  if (text.length < MIN_READABLE) {
    const fallback = fallbackText(html);
    if (fallback.length > text.length) text = fallback;
  }

  return { text: text.slice(0, MAX_TEXT), title, byline };
}

function parseDocument(html: string, url: string): Document {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const base = doc.createElement("base");
  base.setAttribute("href", url);
  doc.head?.prepend(base);
  return doc;
}

function fallbackText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const meta =
    doc.querySelector('meta[name="description"]')?.getAttribute("content") ??
    doc.querySelector('meta[property="og:description"]')?.getAttribute("content") ??
    "";

  doc
    .querySelectorAll("script,style,noscript,svg,canvas,nav,footer,header,aside,form,iframe")
    .forEach((node) => node.remove());
  doc
    .querySelectorAll("p,div,section,article,main,li,br,h1,h2,h3,h4,h5,h6,blockquote,pre,tr")
    .forEach((node) => node.append("\n"));

  const body = normalize(doc.body?.textContent ?? "");
  return normalize([meta.trim(), body].filter(Boolean).join("\n\n"));
}

function normalize(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
