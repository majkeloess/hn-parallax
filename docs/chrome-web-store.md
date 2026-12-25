# Chrome Web Store release guide

Everything needed to publish HN Parallax in the Chrome Web Store, except the actions that require your Google account.

## Package facts

- Name: HN Parallax
- Version source: `package.json` (`pnpm run build` stamps it into `dist/manifest.json`)
- Permissions: `storage`; host permissions for `http://*/*` and `https://*/*`
- Content script: `https://news.ycombinator.com/*`
- Remote code: none. All JavaScript is bundled into `dist/`

## One-time setup

1. Register a Chrome Web Store developer account at https://chrome.google.com/webstore/devconsole with a Google account that has 2-Step Verification enabled. Pay the one-time 5 USD fee and verify the contact email.
2. Make the privacy policy reachable at a public URL. The policy is in [PRIVACY.md](../PRIVACY.md). This repository is currently private, so either make it public (recommended, the license and README are ready) or publish `PRIVACY.md` on a public page. The URL for a public GitHub repository is:
   `https://github.com/majkeloess/hn-parallax/blob/main/PRIVACY.md`
3. Generate the upload package:
   ```sh
   pnpm run package
   ```
   Output: `release/hn-parallax-<version>.zip` with `manifest.json` at the root and no source maps.
4. In the developer dashboard choose **New item**, upload the zip, and fill in the listing and privacy tabs below.

## Store listing copy

**Name**: HN Parallax

**Short description** (from `manifest.json`, 100 characters):

> Understand what a Hacker News article is about and what the discussion thinks, in your language.

**Detailed description**:

> HN Parallax adds a `generate` link to Hacker News story rows and item pages. Clicking it opens a Hacker News-styled page that explains the story from two angles:
>
> • What the article is about: a clear summary of the linked article, including its main claims, evidence, and limits.
> • What Hacker News thinks: a synthesis of the comment thread, including points of agreement, disagreements, and corrections.
>
> Both sections stream in parallel as the model writes. Each section has its own stop and retry controls, and a failed article fetch does not block the discussion summary. Digests are cached locally for 14 days, the output language can be changed per story, and you can copy a follow-up prompt with the story and both summaries into your AI chat.
>
> Bring your own AI provider. Your API key is stored only in your browser and is sent only to the provider you configure. No telemetry, no account, and no developer-operated server.
>
> Not affiliated with Y Combinator or Hacker News.

**Category**: News & Weather (or Productivity)

**Language**: English

**Screenshots** (1280x800, full bleed, square corners; ordered):

1. `store/screenshots/01-hacker-news.png`: the `| generate` link on Hacker News story rows.
2. `store/screenshots/02-digest.png`: a generated digest with both sections.
3. `store/screenshots/03-settings.png`: the provider and language settings page.

**Promotional images** (optional):

- Small promo tile: `store/promo-440x280.png` (440x280)
- Marquee: `store/marquee-1400x560.png` (1400x560)

## Privacy practices tab

**Single purpose**:

> Explain a Hacker News story's linked article and summarize what the Hacker News comment thread thinks, using the AI provider configured by the user.

**Permission justifications**:

- `storage`: Stores the user's provider settings, API key, output language, and a 14-day local cache of generated digests. Nothing is synced to a remote server.
- Host permissions (`http://*/*`, `https://*/*`): Hacker News stories link to arbitrary websites, so the extension fetches the linked article HTML only when the user opens a digest for that story. The same host access is used to call the public Hacker News Algolia API and the AI provider endpoint the user configured. The developer operates no servers.
- Content script on `https://news.ycombinator.com/*`: Adds the `generate` link after the comment link on Hacker News story rows and item pages.

**Remote code**:

> No, I am not using remote code.

**Data usage checkboxes**:

- Website content: the linked article text, story metadata, and Hacker News comments are fetched and sent to the user's configured AI provider to generate the digest.
- Authentication information: the user's API key for their AI provider is stored locally in `chrome.storage.local` and sent only to the provider endpoint they configured.

No other data categories apply. Certify all three limited-use statements (no sale or transfer outside approved uses, no use unrelated to the single purpose, no creditworthiness or lending decisions).

**Privacy policy URL**: the public URL for `PRIVACY.md`, for example
`https://github.com/majkeloess/hn-parallax/blob/main/PRIVACY.md`

## Per-release checklist

Run after merging the release changes into `main` and verifying `dist/` manually in `chrome://extensions`:

1. Bump the version in `package.json` only:
   ```sh
   pnpm version patch --no-git-tag-version
   ```
   Commit it as `chore(release): v<version>` and push to `main`.
2. Wait for the `Verify` GitHub Actions workflow on `main` to pass, then tag and push:
   ```sh
   git tag v<version>
   git push origin v<version>
   ```
   [`.github/workflows/release.yml`](../.github/workflows/release.yml) verifies the tag matches `package.json`, runs `pnpm run package` (format, lint, typecheck, tests, build, zip with `manifest.json` at root and no `.map` files), generates grouped release notes from Conventional Commits via [`cliff.toml`](../cliff.toml) (`git-cliff`), publishes the GitHub Release with `hn-parallax-<version>.zip`, and runs [`scripts/publish-store.mjs`](../scripts/publish-store.mjs) to upload the zip via the Chrome Web Store API v2 and submit it for review (`DEFAULT_PUBLISH`).
3. After approval, Chrome updates installed users automatically.

## Automated store submission setup (one-time)

[`.github/workflows/release.yml`](../.github/workflows/release.yml) authenticates to the Chrome Web Store API v2 with a Google Cloud service account and three GitHub Actions repository secrets:

- `CWS_SERVICE_ACCOUNT_JSON`: JSON key for a service account in a Google Cloud project with the **Chrome Web Store API** (`chromewebstore.googleapis.com`) enabled. Add the service account email in Chrome Web Store Developer Dashboard → **Account**.
- `CWS_PUBLISHER_ID`: Publisher ID from Chrome Web Store Developer Dashboard → **Account** / Publisher settings.
- `CWS_EXTENSION_ID`: 32-character extension ID from the item's store URL or **Package** tab.

## Review notes and risks

- The host permission is broad because story links can point to any domain. The justification above states exact usage. Do not add permissions without updating this guide and the privacy policy.
- The extension sends article and comment text to a provider chosen by the user. This is the core purpose and is disclosed in the listing, privacy policy, and privacy tab.
- The icon uses the Hacker News "Y" mark. The README, options footer, listing description, and privacy policy all state that the project is not affiliated with Y Combinator or Hacker News. If Y Combinator objects, replace the icon with a neutral mark.
- Everything executes from the packaged bundle. There are no remote scripts, `eval` calls, or developer servers.
- Keep the detailed description free of long enumerations of third-party brand names; the Chrome Web Store flags provider lists as keyword spam. Mention the supported providers once, in prose.
