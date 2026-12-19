import { z } from 'zod'
import {
	algoliaCommentSchema,
	flattenComments,
	htmlToText,
	type FlattenedComments,
} from './comments.ts'

export const algoliaItemSchema = z.object({
	id: z.union([z.number(), z.string()]),
	title: z.string().nullable().optional(),
	url: z.string().nullable().optional(),
	text: z.string().nullable().optional(),
	points: z.number().nullable().optional(),
	author: z.string().nullable().optional(),
	type: z.string().nullable().optional(),
	created_at_i: z.number().nullable().optional(),
	children: z.array(algoliaCommentSchema).optional(),
})

export type AlgoliaItem = z.infer<typeof algoliaItemSchema>

export type Story = {
	id: string
	title: string
	url: string | null
	hnUrl: string
	domain: string
	points: number | null
	commentCount: number | null
	selfText: string | null
}

export type StoryThread = {
	story: Story
	thread: FlattenedComments
	author: string | null
	createdAt: number | null
}

export function storyFromAlgolia(item: AlgoliaItem): StoryThread {
	const rawUrl = item.url?.trim() ?? ''
	let url: string | null = null

	if (rawUrl) {
		try {
			const parsed = new URL(rawUrl)
			const isHnItem =
				/(^|\.)news\.ycombinator\.com$/i.test(parsed.hostname) && parsed.pathname === '/item'
			if (!isHnItem && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
				url = parsed.href
			}
		} catch {
			url = null
		}
	}

	const thread = flattenComments({ children: item.children ?? [] })
	const selfText = item.text ? htmlToText(item.text) : null
	const id = String(item.id)

	const story: Story = {
		id,
		title: item.title?.trim() || `Hacker News story ${id}`,
		url,
		hnUrl: `https://news.ycombinator.com/item?id=${id}`,
		domain: url ? new URL(url).hostname.replace(/^www\./i, '') : '',
		points: typeof item.points === 'number' ? item.points : null,
		commentCount: thread.total,
		selfText: selfText || null,
	}

	return {
		story,
		thread,
		author: item.author?.trim() || null,
		createdAt: typeof item.created_at_i === 'number' ? item.created_at_i : null,
	}
}

export function parseAlgoliaItem(raw: unknown): StoryThread {
	const result = algoliaItemSchema.safeParse(raw)
	if (!result.success) {
		throw new Error('Hacker News returned an unexpected story payload.')
	}
	return storyFromAlgolia(result.data)
}

export async function fetchStory(id: string, signal?: AbortSignal): Promise<StoryThread> {
	if (!/^\d+$/.test(id)) throw new Error('Invalid Hacker News story id.')

	let response: Response
	try {
		const init: RequestInit = { credentials: 'omit' }
		if (signal) init.signal = signal
		response = await fetch(`https://hn.algolia.com/api/v1/items/${id}`, init)
	} catch (error) {
		if (signal?.aborted) throw error
		throw new Error('Could not reach Hacker News. Check your connection and try again.')
	}

	if (!response.ok) {
		throw new Error(`Hacker News returned HTTP ${response.status} for this story.`)
	}

	const raw: unknown = await response.json()
	return parseAlgoliaItem(raw)
}
