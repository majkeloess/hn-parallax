import { describe, expect, it } from 'vitest'
import { countComments, flattenComments, htmlToText, parseAlgoliaItem, storyFromAlgolia } from '#hn'

describe('htmlToText', () => {
	it('turns paragraphs and code into readable text', () => {
		expect(htmlToText('<p>Hello <i>world</i></p><p>Second<br>line</p>')).toBe(
			'Hello world\n\nSecond\nline',
		)
	})

	it('decodes named, decimal and hex entities', () => {
		expect(htmlToText('&#34;quoted&#34; &amp; &#x27;single&#x27; &mdash; done')).toBe(
			'"quoted" & \'single\' — done',
		)
	})
})

const tree = {
	children: [
		{
			author: 'alice',
			text: '<p>First top-level</p>',
			children: [
				{ author: 'bob', text: 'Reply to alice', children: [] },
				{
					author: 'carol',
					text: 'Second reply to alice',
					children: [{ author: 'dave', text: 'Deep reply', children: [] }],
				},
			],
		},
		{
			author: 'erin',
			text: 'Second top-level',
			children: [{ author: 'frank', text: 'Reply to erin', children: [] }],
		},
	],
}

describe('flattenComments', () => {
	it('counts every comment including replies', () => {
		expect(countComments(tree)).toBe(6)
	})

	it('visits all top-level comments before replies', () => {
		const result = flattenComments(tree)
		expect(result.total).toBe(6)
		expect(result.included).toBe(6)
		const first = result.text.indexOf('First top-level')
		const second = result.text.indexOf('Second top-level')
		const firstReply = result.text.indexOf('Reply to alice')
		expect(first).toBeGreaterThanOrEqual(0)
		expect(second).toBeGreaterThan(first)
		expect(firstReply).toBeGreaterThan(second)
		expect(result.text).toContain('[alice · top-level]')
		expect(result.text).toContain('[bob · reply, depth 1]')
		expect(result.text).toContain('[dave · reply, depth 2]')
	})

	it('stops at the character budget', () => {
		const result = flattenComments(tree, 120)
		expect(result.included).toBeLessThan(6)
		expect(result.total).toBe(6)
		expect(result.text.length).toBeLessThanOrEqual(130)
	})

	it('truncates very long comments', () => {
		const long = 'word '.repeat(2000)
		const result = flattenComments({
			children: [{ author: 'a', text: long, children: [] }],
		})
		expect(result.included).toBe(1)
		expect(result.text.length).toBeLessThan(2600)
		expect(result.text.endsWith('…')).toBe(true)
	})

	it('skips comments with no text', () => {
		const result = flattenComments({
			children: [
				{ author: 'ghost', text: '', children: [] },
				{ author: 'real', text: 'Actual words', children: [] },
			],
		})
		expect(result.included).toBe(1)
		expect(result.total).toBe(2)
		expect(result.text).toContain('Actual words')
	})
})

describe('storyFromAlgolia & parseAlgoliaItem', () => {
	it('maps an external story and counts nested comments', () => {
		const thread = storyFromAlgolia({
			id: 42,
			title: '  A title  ',
			url: 'https://www.example.com/post',
			points: 120,
			author: 'alice',
			created_at_i: 1700000000,
			children: [
				{
					author: 'bob',
					text: '<p>Top</p>',
					children: [{ author: 'carol', text: 'Reply', children: [] }],
				},
				{ author: 'dave', text: 'Second', children: [] },
			],
		})

		expect(thread.story).toMatchObject({
			id: '42',
			title: 'A title',
			url: 'https://www.example.com/post',
			hnUrl: 'https://news.ycombinator.com/item?id=42',
			domain: 'example.com',
			points: 120,
			commentCount: 3,
			selfText: null,
		})
		expect(thread.thread.total).toBe(3)
		expect(thread.author).toBe('alice')
		expect(thread.createdAt).toBe(1700000000)
	})

	it('treats Hacker News item URLs as self-posts and keeps the text', () => {
		const thread = storyFromAlgolia({
			id: '43',
			title: 'Ask HN: Something',
			url: 'https://news.ycombinator.com/item?id=43',
			text: '<p>Hello <i>world</i></p>',
			children: [],
		})

		expect(thread.story.url).toBeNull()
		expect(thread.story.domain).toBe('')
		expect(thread.story.selfText).toBe('Hello world')
		expect(thread.story.title).toBe('Ask HN: Something')
	})

	it('rejects non-http URLs and falls back on empty metadata', () => {
		const thread = storyFromAlgolia({
			id: 44,
			title: '   ',
			url: 'javascript:alert(1)',
		})

		expect(thread.story.url).toBeNull()
		expect(thread.story.title).toBe('Hacker News story 44')
		expect(thread.story.points).toBeNull()
		expect(thread.story.commentCount).toBe(0)
		expect(thread.author).toBeNull()
		expect(thread.createdAt).toBeNull()
	})

	it('rejects malformed Algolia payloads at the Zod boundary', () => {
		expect(() => parseAlgoliaItem(null)).toThrow(/unexpected story payload/i)
		expect(() => parseAlgoliaItem({ title: 'missing id' })).toThrow(/unexpected story payload/i)
		expect(() => parseAlgoliaItem({ id: 1, points: 'not-a-number' })).toThrow(
			/unexpected story payload/i,
		)
	})
})
