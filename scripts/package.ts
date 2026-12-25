import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'

const versionSchema = z.object({
	version: z.string(),
})

const { version } = versionSchema.parse(JSON.parse(await readFile('package.json', 'utf8')))
const parts = version.split('.')
if (!/^\d+(\.\d+){0,3}$/.test(version) || parts.some((part) => Number(part) > 65535)) {
	throw new Error(
		`package.json version "${version}" is not valid for a Chrome extension (1 to 4 dot-separated integers, each 0-65535).`,
	)
}

const manifestPath = 'dist/manifest.json'
if (!existsSync(manifestPath)) {
	throw new Error('dist/manifest.json is missing. Run `pnpm run verify` first.')
}
const manifest = versionSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')))
if (manifest.version !== version) {
	throw new Error(
		`dist/manifest.json version (${manifest.version}) does not match package.json (${version}). Run \`pnpm run build\` first.`,
	)
}

const required = [
	'manifest.json',
	'background.js',
	'content.js',
	'options.html',
	'options.js',
	'digest.html',
	'digest.js',
	'icons/icon128.png',
]
for (const file of required) {
	if (!existsSync(`dist/${file}`)) {
		throw new Error(`Missing dist/${file}. Run \`pnpm run verify\` first.`)
	}
}

await mkdir('release', { recursive: true })
const zipPath = resolve('release', `hn-parallax-${version}.zip`)
await rm(zipPath, { force: true })

const result = spawnSync(
	'zip',
	['-r', '-q', zipPath, '.', '-x', '*.map', '-x', '.DS_Store', '-x', '*.DS_Store'],
	{ cwd: 'dist', stdio: 'inherit' },
)
if (result.error) {
	throw new Error(`Could not run zip: ${result.error.message}`)
}
if (result.status !== 0) {
	throw new Error(`zip exited with status ${String(result.status)}`)
}

const { size } = await stat(zipPath)
console.log(`Packaged release/hn-parallax-${version}.zip (${Math.round(size / 1024)} KB)`)
