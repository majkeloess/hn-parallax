import { existsSync, watch as watchFile } from 'node:fs'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import esbuild from 'esbuild'
import { z } from 'zod'

const watch = process.argv.includes('--watch')
const outdir = 'dist'

const STATIC_ASSETS: ReadonlyArray<readonly [string, string]> = [
	['src/options/options.html', `${outdir}/options.html`],
	['src/options/options.css', `${outdir}/options.css`],
	['src/digest/digest.html', `${outdir}/digest.html`],
	['src/digest/digest.css', `${outdir}/digest.css`],
	['src/content/content.css', `${outdir}/content.css`],
]

const packageJsonSchema = z.object({
	version: z.string().min(1),
})

const manifestJsonSchema = z.looseObject({
	version: z.string().optional(),
})

async function copyStaticAssets(): Promise<void> {
	const pkg = packageJsonSchema.parse(JSON.parse(await readFile('package.json', 'utf8')))
	await cp('public', outdir, { recursive: true })
	for (const [from, to] of STATIC_ASSETS) {
		await cp(from, to)
	}

	// package.json is the single source of the release version.
	const manifestPath = `${outdir}/manifest.json`
	const manifest = manifestJsonSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')))
	manifest.version = pkg.version
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

await rm(outdir, { recursive: true, force: true })
await mkdir(outdir, { recursive: true })
await copyStaticAssets()

if (!existsSync('public/icons/icon128.png')) {
	console.warn(
		'Warning: public/icons/icon128.png is missing. The extension will load without icons.',
	)
}

const context = await esbuild.context({
	entryPoints: {
		background: 'src/background/index.ts',
		content: 'src/content/index.ts',
		options: 'src/options/index.ts',
		digest: 'src/digest/index.ts',
	},
	outdir,
	bundle: true,
	minify: !watch,
	format: 'iife',
	target: 'chrome120',
	platform: 'browser',
	sourcemap: true,
	logLevel: 'info',
})

if (watch) {
	await context.watch()
	for (const [from, to] of STATIC_ASSETS) {
		watchFile(from, () => {
			void cp(from, to).catch((error: unknown) => {
				console.error(`Failed to copy ${from}:`, error)
			})
		})
	}
	console.log('Watching for changes. Load dist/ as an unpacked extension.')
} else {
	await context.rebuild()
	await context.dispose()
	console.log('Built dist/. Load it as an unpacked extension in chrome://extensions.')
}
