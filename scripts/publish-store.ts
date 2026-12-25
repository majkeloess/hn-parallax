import { createSign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

const CWS_SCOPE = 'https://www.googleapis.com/auth/chromewebstore'
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token'
const CWS_API_ORIGIN = 'https://chromewebstore.googleapis.com'
const DEFAULT_POLL_INTERVAL_MS = 5_000
const DEFAULT_POLL_TIMEOUT_MS = 5 * 60_000

const serviceAccountSchema = z.object({
	client_email: z.string().min(1),
	private_key: z.string().min(1),
	token_uri: z
		.url()
		.refine(
			(value) => {
				const parsed = new URL(value)
				return (
					parsed.protocol === 'https:' &&
					(parsed.hostname === 'oauth2.googleapis.com' ||
						parsed.hostname.endsWith('.googleapis.com'))
				)
			},
			{ message: 'token_uri must be an HTTPS googleapis.com endpoint' },
		)
		.optional(),
})

export type ServiceAccount = z.infer<typeof serviceAccountSchema>

const tokenResponseSchema = z.object({
	access_token: z.string().min(1),
})

const uploadStateSchema = z.enum([
	'UPLOAD_STATE_UNSPECIFIED',
	'IN_PROGRESS',
	'SUCCEEDED',
	'FAILED',
	'NOT_FOUND',
])

const uploadResponseSchema = z.object({
	uploadState: uploadStateSchema,
	crxVersion: z.string().optional(),
})

const fetchStatusResponseSchema = z.object({
	lastAsyncUploadState: uploadStateSchema.optional(),
})

const publishResponseSchema = z.object({
	state: z.string().min(1),
})

export type PublishExtensionOptions = {
	zipBytes: Uint8Array
	publisherId: string
	extensionId: string
	serviceAccount: ServiceAccount
	fetchImpl?: typeof fetch
	sleep?: (ms: number) => Promise<void>
	pollIntervalMs?: number
	pollTimeoutMs?: number
}

export type PublishExtensionResult = {
	crxVersion: string | undefined
	publishState: string
}

function base64UrlEncode(input: string): string {
	return Buffer.from(input).toString('base64url')
}

export function parseServiceAccount(rawJson: string): ServiceAccount {
	let parsed: unknown
	try {
		parsed = JSON.parse(rawJson)
	} catch (error) {
		throw new Error(
			`CWS_SERVICE_ACCOUNT_JSON is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	return serviceAccountSchema.parse(parsed)
}

export function createServiceAccountJwt(
	serviceAccount: ServiceAccount,
	nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
	const tokenUri = serviceAccount.token_uri ?? DEFAULT_TOKEN_URI
	const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
	const payload = base64UrlEncode(
		JSON.stringify({
			iss: serviceAccount.client_email,
			scope: CWS_SCOPE,
			aud: tokenUri,
			iat: nowSeconds,
			exp: nowSeconds + 3600,
		}),
	)
	const signingInput = `${header}.${payload}`
	const signer = createSign('RSA-SHA256')
	signer.update(signingInput)
	signer.end()
	const signature = signer.sign(serviceAccount.private_key, 'base64url')
	return `${signingInput}.${signature}`
}

async function readJsonOrThrow(response: Response, label: string): Promise<unknown> {
	const text = await response.text()
	if (!response.ok) {
		throw new Error(`${label} failed (${response.status} ${response.statusText}): ${text}`)
	}
	try {
		return JSON.parse(text)
	} catch {
		throw new Error(`${label} returned invalid JSON: ${text}`)
	}
}

export async function exchangeJwtForAccessToken(
	serviceAccount: ServiceAccount,
	fetchImpl: typeof fetch = fetch,
): Promise<string> {
	const tokenUri = serviceAccount.token_uri ?? DEFAULT_TOKEN_URI
	const assertion = createServiceAccountJwt(serviceAccount)
	const body = new URLSearchParams({
		grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
		assertion,
	})
	const response = await fetchImpl(tokenUri, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: body.toString(),
	})
	const payload = tokenResponseSchema.parse(await readJsonOrThrow(response, 'OAuth token exchange'))
	return payload.access_token
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolvePromise) => {
		setTimeout(resolvePromise, ms)
	})
}

export async function publishExtension({
	zipBytes,
	publisherId,
	extensionId,
	serviceAccount,
	fetchImpl = fetch,
	sleep = defaultSleep,
	pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
	pollTimeoutMs = DEFAULT_POLL_TIMEOUT_MS,
}: PublishExtensionOptions): Promise<PublishExtensionResult> {
	const accessToken = await exchangeJwtForAccessToken(serviceAccount, fetchImpl)
	const itemPath = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(extensionId)}`
	const authHeaders = { Authorization: `Bearer ${accessToken}` }

	const uploadResponse = await fetchImpl(`${CWS_API_ORIGIN}/upload/v2/${itemPath}:upload`, {
		method: 'POST',
		headers: {
			...authHeaders,
			'Content-Type': 'application/zip',
		},
		body: Buffer.from(zipBytes),
	})
	const uploadResult = uploadResponseSchema.parse(
		await readJsonOrThrow(uploadResponse, 'Chrome Web Store upload'),
	)

	let uploadState = uploadResult.uploadState
	if (uploadState === 'IN_PROGRESS') {
		const deadline = Date.now() + pollTimeoutMs
		while (uploadState === 'IN_PROGRESS') {
			if (Date.now() >= deadline) {
				throw new Error(
					`Timed out waiting for Chrome Web Store upload to finish after ${pollTimeoutMs}ms.`,
				)
			}
			await sleep(pollIntervalMs)
			const statusResponse = await fetchImpl(`${CWS_API_ORIGIN}/v2/${itemPath}:fetchStatus`, {
				method: 'GET',
				headers: authHeaders,
			})
			const status = fetchStatusResponseSchema.parse(
				await readJsonOrThrow(statusResponse, 'Chrome Web Store fetchStatus'),
			)
			uploadState = status.lastAsyncUploadState ?? 'UPLOAD_STATE_UNSPECIFIED'
		}
	}

	if (uploadState !== 'SUCCEEDED') {
		throw new Error(`Chrome Web Store upload ended with state "${uploadState}".`)
	}

	const publishResponse = await fetchImpl(`${CWS_API_ORIGIN}/v2/${itemPath}:publish`, {
		method: 'POST',
		headers: {
			...authHeaders,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }),
	})
	const publishResult = publishResponseSchema.parse(
		await readJsonOrThrow(publishResponse, 'Chrome Web Store publish'),
	)

	return {
		crxVersion: uploadResult.crxVersion,
		publishState: publishResult.state,
	}
}

function requireEnv(name: string): string {
	const value = process.env[name]?.trim()
	if (!value) {
		throw new Error(`Missing required environment variable: ${name}`)
	}
	return value
}

async function main(): Promise<void> {
	const zipArg = process.argv[2]
	if (!zipArg) {
		throw new Error('Usage: node scripts/publish-store.ts <path-to-extension.zip>')
	}

	const serviceAccount = parseServiceAccount(requireEnv('CWS_SERVICE_ACCOUNT_JSON'))
	const publisherId = requireEnv('CWS_PUBLISHER_ID')
	const extensionId = requireEnv('CWS_EXTENSION_ID')
	const zipBytes = await readFile(resolve(zipArg))

	const result = await publishExtension({
		zipBytes,
		publisherId,
		extensionId,
		serviceAccount,
	})
	const versionLabel = result.crxVersion ? ` v${result.crxVersion}` : ''
	console.log(
		`Submitted HN Parallax${versionLabel} to Chrome Web Store (state: ${result.publishState}).`,
	)
}

const entryArg = process.argv[1]
const isEntryPoint =
	typeof entryArg === 'string' && import.meta.url === pathToFileURL(resolve(entryArg)).href

if (isEntryPoint) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error))
		process.exitCode = 1
	})
}
