import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import esbuild from "esbuild";

const watch = process.argv.includes("--watch");
const outdir = "dist";
const pkg = JSON.parse(await readFile("package.json", "utf8"));

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

await cp("public", outdir, { recursive: true });
await cp("src/options.html", `${outdir}/options.html`);
await cp("src/options.css", `${outdir}/options.css`);
await cp("src/digest.html", `${outdir}/digest.html`);
await cp("src/digest.css", `${outdir}/digest.css`);
await cp("src/content.css", `${outdir}/content.css`);

// package.json is the single source of the release version.
const manifestPath = `${outdir}/manifest.json`;
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.version = pkg.version;
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

if (!existsSync("public/icons/icon128.png")) {
  console.warn("Warning: public/icons/icon128.png is missing. The extension will load without icons.");
}

const context = await esbuild.context({
  entryPoints: {
    background: "src/background.ts",
    content: "src/content/index.ts",
    options: "src/options.ts",
    digest: "src/digest/index.ts",
  },
  outdir,
  bundle: true,
  format: "iife",
  target: "chrome120",
  platform: "browser",
  sourcemap: true,
  logLevel: "info",
});

if (watch) {
  await context.watch();
  console.log("Watching for changes. Load dist/ as an unpacked extension.");
} else {
  await context.rebuild();
  await context.dispose();
  console.log("Built dist/. Load it as an unpacked extension in chrome://extensions.");
}