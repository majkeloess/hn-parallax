// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	ARTICLE_FETCH_TIMEOUT_MS,
	extractArticle,
	fetchArticleHtml,
	isBlockedArticleHost,
	loadArticle,
} from '#article'
import type { Story } from '#hn'

afterEach(() => {
	vi.restoreAllMocks()
})

const SAMPLE_HTML = `<!doctype html>
<html>
<head>
  <title>How SQLite Tests Its Own Code</title>
  <meta name="description" content="A deep dive into SQLite testing practices." />
</head>
<body>
  <nav>Home | About | Archive</nav>
  <article>
    <h1>How SQLite Tests Its Own Code</h1>
    <p class="byline">By Jane Engineer</p>
    <p>SQLite ships with more than six hundred times as much test code as library code. Every branch in the core database engine is exercised under fault injection, out-of-memory errors, and power-loss simulations so that corruption bugs are caught long before a release reaches production systems.</p>
    <p>The test harnesses include TH3 for embedded certification, SQL Logic Test for cross-engine query verification, and Tcl-based suites that run millions of assertions across operating systems and compilers.</p>
    <p>Because SQLite runs inside phones, browsers, and aircraft, its authors treat crash recovery and deterministic behavior as non-negotiable invariants rather than afterthoughts.</p>
  </article>
  <footer>Copyright 2026</footer>
</body>
</html>`

const baseStory: Story = {
	id: '101',
	title: 'How SQLite Tests Its Own Code',
	url: 'https://example.com/sqlite-testing',
	hnUrl: 'https://news.ycombinator.com/item?id=101',
	domain: 'example.com',
	points: 200,
	commentCount: 50,
	selfText: null,
}

describe('isBlockedArticleHost', () => {
	it('blocks localhost, local domains, and single-label hostnames', () => {
		expect(isBlockedArticleHost('localhost')).toBe(true)
		expect(isBlockedArticleHost('LOCALHOST.')).toBe(true)
		expect(isBlockedArticleHost('app.localhost')).toBe(true)
		expect(isBlockedArticleHost('printer.local')).toBe(true)
		expect(isBlockedArticleHost('service.internal')).toBe(true)
		expect(isBlockedArticleHost('router.home.arpa')).toBe(true)
		expect(isBlockedArticleHost('box.lan')).toBe(true)
		expect(isBlockedArticleHost('intranet')).toBe(true)
		expect(isBlockedArticleHost('')).toBe(true)
	})

	it('blocks private, loopback, link-local, CGNAT, and reserved IPv4 addresses', () => {
		for (const ip of [
			'0.0.0.0',
			'10.0.0.1',
			'100.64.0.1',
			'100.127.255.254',
			'127.0.0.1',
			'127.255.255.254',
			'169.254.169.254',
			'172.16.0.1',
			'172.31.255.255',
			'192.168.1.1',
			'224.0.0.1',
			'255.255.255.255',
		]) {
			expect(isBlockedArticleHost(ip), ip).toBe(true)
		}
	})

	it('blocks private, loopback, link-local, and IPv4-mapped IPv6 addresses', () => {
		for (const ip of [
			'[::]',
			'[::1]',
			'[fc00::1]',
			'[fd12:3456::1]',
			'[fe80::1]',
			'[febf::1]',
			'[ff02::1]',
			'[::ffff:127.0.0.1]',
			'[::ffff:7f00:1]',
			'[::ffff:a9fe:a9fe]',
			'[::ffff:c0a8:101]',
		]) {
			expect(isBlockedArticleHost(ip), ip).toBe(true)
		}
	})

	it('allows public domains and public IP addresses', () => {
		for (const host of [
			'example.com',
			'sub.domain.org',
			'1.1.1.1',
			'8.8.8.8',
			'172.15.0.1',
			'172.32.0.1',
			'100.63.255.255',
			'100.128.0.1',
			'[2606:4700:4700::1111]',
			'[::ffff:808:808]',
		]) {
			expect(isBlockedArticleHost(host), host).toBe(false)
		}
	})
})

describe('fetchArticleHtml', () => {
	it('rejects private/loopback URLs (including obfuscated IPv4) before fetching', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch')

		for (const url of [
			'http://localhost:8080/secret',
			'http://127.0.0.1/admin',
			'http://0x7f000001/admin',
			'http://2130706433/admin',
			'http://169.254.169.254/latest/meta-data/',
			'http://[::1]:3000/',
			'http://[::ffff:127.0.0.1]/',
		]) {
			await expect(fetchArticleHtml(url)).rejects.toThrow(/Private or local network/)
		}
		expect(fetchSpy).not.toHaveBeenCalled()
	})

	it('rejects URLs with embedded credentials before fetching', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch')
		await expect(fetchArticleHtml('https://user:pass@example.com/article')).rejects.toThrow(
			/embedded credentials/,
		)
		expect(fetchSpy).not.toHaveBeenCalled()
	})

	it('rejects redirects that land on a private or loopback host', async () => {
		const response = new Response('<html><body>secret</body></html>', {
			status: 200,
			headers: { 'content-type': 'text/html' },
		})
		Object.defineProperty(response, 'url', {
			value: 'http://127.0.0.1:8080/internal',
		})
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)

		await expect(fetchArticleHtml('https://example.com/redirect')).rejects.toThrow(
			/Private or local network/,
		)
	})

	it('rejects PDF responses cleanly', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('%PDF-1.7', {
				status: 200,
				headers: { 'content-type': 'application/pdf' },
			}),
		)

		await expect(fetchArticleHtml('https://example.com/paper.pdf')).rejects.toThrow(/PDF/)
	})

	it('times out stalled article fetches without retrying', async () => {
		expect(ARTICLE_FETCH_TIMEOUT_MS).toBe(10_000)
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
			(_input, init) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => {
						reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'))
					})
				}),
		)

		await expect(fetchArticleHtml('https://example.com/slow', undefined, 20)).rejects.toThrow(
			/took too long to load/,
		)
		expect(fetchSpy).toHaveBeenCalledTimes(1)
	})
})

describe('extractArticle', () => {
	it('extracts main article prose while stripping nav and footer chrome', () => {
		const extracted = extractArticle(
			SAMPLE_HTML,
			'https://example.com/sqlite-testing',
			'text/html; charset=utf-8',
		)
		expect(extracted.text).toContain('six hundred times as much test code')
		expect(extracted.text).toContain('TH3 for embedded certification')
		expect(extracted.text).not.toContain('Copyright 2026')
	})

	it('passes through plain text documents directly', () => {
		const extracted = extractArticle(
			'Plain RFC text\n\n\n\nSecond paragraph',
			'https://example.com/rfc.txt',
			'text/plain',
		)
		expect(extracted.text).toBe('Plain RFC text\n\nSecond paragraph')
	})
})

describe('loadArticle', () => {
	it('returns ready web result when article fetch and extraction succeed', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(SAMPLE_HTML, {
				status: 200,
				headers: { 'content-type': 'text/html; charset=utf-8' },
			}),
		)

		const result = await loadArticle(baseStory, new AbortController().signal)
		expect(result.kind).toBe('ready')
		if (result.kind === 'ready') {
			expect(result.source).toBe('web')
			expect(result.text).toContain('SQLite ships with')
		}
	})

	it('falls back to HN selfText when fetching the external URL fails', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('forbidden', { status: 403 }))

		const result = await loadArticle(
			{ ...baseStory, selfText: 'Author note posted on HN.' },
			new AbortController().signal,
		)
		expect(result).toEqual({
			kind: 'ready',
			source: 'hn',
			text: 'Author note posted on HN.',
		})
	})

	it('returns unavailable with reason when URL fetch fails and no selfText exists', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('forbidden', { status: 403 }))

		const result = await loadArticle(baseStory, new AbortController().signal)
		expect(result).toEqual({
			kind: 'unavailable',
			reason: 'The article site returned HTTP 403.',
		})
	})

	it('returns unavailable with null reason for a text-less HN post', async () => {
		const result = await loadArticle(
			{ ...baseStory, url: null, selfText: null },
			new AbortController().signal,
		)
		expect(result).toEqual({ kind: 'unavailable', reason: null })
	})
})
