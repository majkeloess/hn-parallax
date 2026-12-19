import { z } from 'zod'

export type AlgoliaComment = {
	author?: string | null | undefined
	text?: string | null | undefined
	children?: AlgoliaComment[] | undefined
}

export const algoliaCommentSchema: z.ZodType<AlgoliaComment> = z.lazy(() =>
	z.object({
		author: z.string().nullable().optional(),
		text: z.string().nullable().optional(),
		children: z.array(algoliaCommentSchema).optional(),
	}),
)

export type FlattenedComments = {
	text: string
	included: number
	total: number
}

const TOP_LEVEL_LIMIT = 2400
const REPLY_LIMIT = 1200
export const DEFAULT_COMMENT_BUDGET = 16000

const NAMED_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	mdash: '—',
	ndash: '–',
	hellip: '…',
	rsquo: '’',
	lsquo: '‘',
	ldquo: '“',
	rdquo: '”',
	middot: '·',
	bull: '•',
	copy: '©',
}

function safeCodePoint(code: number): string {
	try {
		return String.fromCodePoint(code)
	} catch {
		return ''
	}
}

export function decodeEntities(input: string): string {
	return input
		.replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => safeCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_match, dec: string) => safeCodePoint(Number.parseInt(dec, 10)))
		.replace(
			/&([a-z][a-z0-9]+);/gi,
			(match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match,
		)
}

export function htmlToText(html: string): string {
	if (!html) return ''
	const withoutTags = html
		.replace(/<\s*br\s*\/?>/gi, '\n')
		.replace(/<\s*\/p\s*>/gi, '\n\n')
		.replace(/<\s*\/div\s*>/gi, '\n')
		.replace(/<\s*\/pre\s*>/gi, '\n\n')
		.replace(/<\s*\/li\s*>/gi, '\n')
		.replace(/<[^>]*>/g, '')

	return decodeEntities(withoutTags)
		.replace(/\u00a0/g, ' ')
		.replace(/[ \t]+\n/g, '\n')
		.replace(/\n[ \t]+/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim()
}

export function countComments(root: { children?: AlgoliaComment[] | undefined }): number {
	let count = 0
	const stack: AlgoliaComment[] = [...(root.children ?? [])]
	while (stack.length > 0) {
		const node = stack.pop()
		if (!node) continue
		count++
		if (node.children?.length) stack.push(...node.children)
	}
	return count
}

/**
 * Flattens an Algolia comment tree breadth-first so the model sees every
 * top-level viewpoint before deeper replies. The result is capped by `budget`.
 */
export function flattenComments(
	root: { children?: AlgoliaComment[] | undefined },
	budget = DEFAULT_COMMENT_BUDGET,
): FlattenedComments {
	const total = countComments(root)
	const queue: Array<{ node: AlgoliaComment; depth: number }> = (root.children ?? []).map(
		(node) => ({
			node,
			depth: 0,
		}),
	)
	const parts: string[] = []
	let used = 0
	let included = 0

	while (queue.length > 0) {
		const item = queue.shift()
		if (!item) break
		const { node, depth } = item
		for (const child of node.children ?? []) {
			queue.push({ node: child, depth: depth + 1 })
		}

		const text = htmlToText(node.text ?? '')
		if (!text) continue

		const author = node.author?.trim() || 'unknown'
		const label = depth === 0 ? 'top-level' : `reply, depth ${depth}`
		const limit = depth === 0 ? TOP_LEVEL_LIMIT : REPLY_LIMIT
		const block = `[${author} · ${label}]\n${truncate(text, limit)}`

		if (used + block.length + 2 > budget) {
			if (depth === 0 && parts.length === 0) {
				parts.push(truncate(block, budget))
				included++
			}
			break
		}

		parts.push(block)
		used += block.length + 2
		included++
	}

	return { text: parts.join('\n\n'), included, total }
}

function truncate(text: string, max: number): string {
	if (text.length <= max) return text
	return `${text.slice(0, max).trimEnd()}…`
}
