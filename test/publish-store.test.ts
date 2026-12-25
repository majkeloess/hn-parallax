import { createVerify, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
	createServiceAccountJwt,
	parseServiceAccount,
	publishExtension,
	type ServiceAccount,
} from '../scripts/publish-store.ts'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
	modulusLength: 2048,
	publicKeyEncoding: { type: 'spki', format: 'pem' },
	privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

const serviceAccount: ServiceAccount = {
	client_email: 'cws-publisher@test-project.iam.gserviceaccount.com',
	private_key: privateKey,
	token_uri: 'https://oauth2.googleapis.com/token',
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	})
}

function requestUrl(input: string | URL | Request): string {
	if (typeof input === 'string') return input
	if (input instanceof URL) return input.toString()
	return input.url
}

describe('parseServiceAccount', () => {
	it('parses valid service account JSON', () => {
		const parsed = parseServiceAccount(JSON.stringify(serviceAccount))
		expect(parsed.client_email).toBe(serviceAccount.client_email)
	})

	it('rejects malformed JSON', () => {
		expect(() => parseServiceAccount('not-json')).toThrow(/not valid JSON/)
	})

	it('rejects non-Google token_uri endpoints', () => {
		expect(() =>
			parseServiceAccount(
				JSON.stringify({ ...serviceAccount, token_uri: 'https://evil.example/token' }),
			),
		).toThrow(/googleapis\.com/)
	})
})

describe('createServiceAccountJwt', () => {
	it('signs a valid RS256 JWT with the chromewebstore scope', () => {
		const jwt = createServiceAccountJwt(serviceAccount, 1_700_000_000)
		const parts = jwt.split('.')
		expect(parts).toHaveLength(3)

		const [encodedHeader, encodedPayload, signature] = parts
		if (!encodedHeader || !encodedPayload || !signature) {
			throw new Error('Expected 3 JWT segments')
		}

		const payload: unknown = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'))
		expect(payload).toEqual({
			iss: serviceAccount.client_email,
			scope: 'https://www.googleapis.com/auth/chromewebstore',
			aud: 'https://oauth2.googleapis.com/token',
			iat: 1_700_000_000,
			exp: 1_700_003_600,
		})

		const verifier = createVerify('RSA-SHA256')
		verifier.update(`${encodedHeader}.${encodedPayload}`)
		verifier.end()
		expect(verifier.verify(publicKey, signature, 'base64url')).toBe(true)
	})
})

describe('publishExtension', () => {
	it('exchanges JWT, uploads zip, polls IN_PROGRESS status, and publishes', async () => {
		const calls: Array<{ url: string; method: string | undefined }> = []
		const fetchImpl: typeof fetch = vi.fn<typeof fetch>(async (input, init) => {
			const url = requestUrl(input)
			calls.push({ url, method: init?.method })
			if (url === 'https://oauth2.googleapis.com/token') {
				return jsonResponse({ access_token: 'tok-123' })
			}
			if (url.endsWith(':upload')) {
				const headers = new Headers(init?.headers)
				expect(headers.get('Authorization')).toBe('Bearer tok-123')
				expect(headers.get('Content-Type')).toBe('application/zip')
				return jsonResponse({ uploadState: 'IN_PROGRESS', crxVersion: '0.1.2' })
			}
			if (url.endsWith(':fetchStatus')) {
				return jsonResponse({ lastAsyncUploadState: 'SUCCEEDED' })
			}
			if (url.endsWith(':publish')) {
				expect(typeof init?.body).toBe('string')
				if (typeof init?.body === 'string') {
					expect(JSON.parse(init.body)).toEqual({ publishType: 'DEFAULT_PUBLISH' })
				}
				return jsonResponse({ state: 'PENDING_REVIEW' })
			}
			throw new Error(`Unexpected URL: ${url}`)
		})

		const sleep = vi.fn(async () => {})
		const result = await publishExtension({
			zipBytes: Buffer.from('fake-zip'),
			publisherId: 'pub-1',
			extensionId: 'ext-1',
			serviceAccount,
			fetchImpl,
			sleep,
			pollIntervalMs: 1,
		})

		expect(result).toEqual({ crxVersion: '0.1.2', publishState: 'PENDING_REVIEW' })
		expect(sleep).toHaveBeenCalledTimes(1)
		expect(calls).toEqual([
			{ url: 'https://oauth2.googleapis.com/token', method: 'POST' },
			{
				url: 'https://chromewebstore.googleapis.com/upload/v2/publishers/pub-1/items/ext-1:upload',
				method: 'POST',
			},
			{
				url: 'https://chromewebstore.googleapis.com/v2/publishers/pub-1/items/ext-1:fetchStatus',
				method: 'GET',
			},
			{
				url: 'https://chromewebstore.googleapis.com/v2/publishers/pub-1/items/ext-1:publish',
				method: 'POST',
			},
		])
	})

	it('throws when upload fails', async () => {
		const fetchImpl: typeof fetch = vi.fn<typeof fetch>(async (input) => {
			const url = requestUrl(input)
			if (url === 'https://oauth2.googleapis.com/token') {
				return jsonResponse({ access_token: 'tok-123' })
			}
			if (url.endsWith(':upload')) {
				return jsonResponse({ uploadState: 'FAILED' })
			}
			throw new Error(`Unexpected URL: ${url}`)
		})

		await expect(
			publishExtension({
				zipBytes: Buffer.from('fake-zip'),
				publisherId: 'pub-1',
				extensionId: 'ext-1',
				serviceAccount,
				fetchImpl,
			}),
		).rejects.toThrow(/ended with state "FAILED"/)
	})
})
