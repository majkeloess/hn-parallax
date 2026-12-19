# HN Parallax

HN Parallax is a Manifest V3 Chrome extension that adds a `generate` link to Hacker News stories. The link opens a digest in your language with two sections: **What the article is about** and **What Hacker News thinks**.

Digests are cached locally for 14 days and listed in settings.

## Install

Requires Node.js 20 or later and a Chromium browser.

```sh
npm install
npm run build
```

Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/`. Click the extension icon to open settings.

## Configure a provider

Select one provider in settings:

- **OpenAI-compatible.** Works with OpenAI, OpenRouter, Groq, Together, Ollama, LM Studio, and other compatible APIs. Include the API version in the base URL, such as `https://api.openai.com/v1` or `http://localhost:11434/v1`. Local servers do not need a key.
- **Anthropic.** Uses the Anthropic Messages API.
- **Google Gemini.** Uses the Google Gemini API.

API keys stay in `chrome.storage.local`. The extension sends a key only to the provider endpoint you configure.

## Development

| Command             | What it does                        |
| ------------------- | ----------------------------------- |
| `npm run build`     | Builds `dist/`.                     |
| `npm run watch`     | Rebuilds `dist/` when files change. |
| `npm run typecheck` | Checks types with `tsc --noEmit`.   |
| `npm test`          | Runs the Vitest suite.              |
| `npm run check`     | Runs typecheck, tests, and build.   |

## Release

Change the version in `package.json`. The build copies it into `dist/manifest.json`.

```sh
npm run package
```

`npm run package` runs the checks and writes `release/hn-parallax-<version>.zip`. The zip has `manifest.json` at the root and no source maps. Upload it in the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole).

See [docs/chrome-web-store.md](docs/chrome-web-store.md) for the listing copy and release checklist. The privacy policy is [PRIVACY.md](PRIVACY.md).

## Privacy and permissions

- `storage`: Stores provider settings, the language preference, and cached digests.
- `http://*/*` and `https://*/*`: Fetches the article you open, queries the Hacker News Algolia API, and calls the AI provider endpoint you configure. On Hacker News, the content script only adds the `generate` link.

The extension collects no telemetry. It is not affiliated with Y Combinator or Hacker News.
