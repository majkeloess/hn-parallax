import { htmlToText } from "./html";

export interface AlgoliaComment {
  author?: string | null;
  text?: string | null;
  children?: AlgoliaComment[];
}

export interface FlattenedComments {
  text: string;
  included: number;
  total: number;
}

const TOP_LEVEL_LIMIT = 2400;
const REPLY_LIMIT = 1200;
export const DEFAULT_COMMENT_BUDGET = 16000;

export function countComments(root: { children?: AlgoliaComment[] }): number {
  let count = 0;
  const stack: AlgoliaComment[] = [...(root.children ?? [])];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    count++;
    if (node.children?.length) stack.push(...node.children);
  }
  return count;
}

/**
 * Flattens an Algolia comment tree breadth-first so the model sees every
 * top-level viewpoint before deeper replies. The result is capped by `budget`.
 */
export function flattenComments(
  root: { children?: AlgoliaComment[] },
  budget = DEFAULT_COMMENT_BUDGET,
): FlattenedComments {
  const total = countComments(root);
  const queue: Array<{ node: AlgoliaComment; depth: number }> = (root.children ?? []).map((node) => ({
    node,
    depth: 0,
  }));
  const parts: string[] = [];
  let used = 0;
  let included = 0;

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    const { node, depth } = item;
    for (const child of node.children ?? []) {
      queue.push({ node: child, depth: depth + 1 });
    }

    const text = htmlToText(node.text ?? "");
    if (!text) continue;

    const author = node.author?.trim() || "unknown";
    const label = depth === 0 ? "top-level" : `reply, depth ${depth}`;
    const limit = depth === 0 ? TOP_LEVEL_LIMIT : REPLY_LIMIT;
    const block = `[${author} · ${label}]\n${truncate(text, limit)}`;

    if (used + block.length + 2 > budget) {
      if (depth === 0 && parts.length === 0) {
        // Always include at least one comment, even with a tiny budget.
        parts.push(truncate(block, budget));
        included++;
      }
      break;
    }

    parts.push(block);
    used += block.length + 2;
    included++;
  }

  return { text: parts.join("\n\n"), included, total };
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()}…`;
}
