# HN Parallax Privacy Policy

HN Parallax is a Chrome extension that explains a Hacker News story using an AI provider you configure. This policy describes what data the extension handles.

Last updated: December 19, 2026

## Data the extension handles

- **Settings and API key.** Your provider, base URL, model, output language, and API key are stored only in this browser using `chrome.storage.local`. The API key is sent only to the AI provider endpoint you configure (OpenAI, Anthropic, Google Gemini, or a custom OpenAI-compatible URL). It is never sent to the developer of HN Parallax or to any other party.
- **Hacker News story data.** When you open a digest, the extension requests the story and its comments from the public Hacker News Algolia API (`hn.algolia.com`) and fetches the linked article from its website. It reads the page to extract the article text used for the digest.
- **AI prompts.** To generate a digest, the extension sends the story title, article text, and Hacker News comments to the AI provider you configured. If you use a third-party provider, that provider's own privacy policy governs how it handles the data you send to it.
- **Local cache.** Completed digests are stored locally in `chrome.storage.local` for 14 days, keyed by story, provider, model, and language. You can clear the cache at any time from the settings page.

## What the extension does not do

- No analytics, telemetry, crash reporting, advertising, or tracking.
- No data is sent to the developer of HN Parallax or to any server operated by the developer.
- User data is not sold, rented, or transferred to anyone other than the AI provider you choose and the websites the extension fetches to produce the digest.
- The extension does not collect health, financial, location, browsing history, or personal communications data.

## Permissions

- `storage`: saves your provider settings, API key, output language, and cached digests locally in your browser.
- Host permissions for `http://*/*` and `https://*/*`: let the extension fetch the article linked from a Hacker News story, call the Hacker News Algolia API, and call the AI provider endpoint you configure. The content script that adds `generate` links runs only on `news.ycombinator.com`.

## Data retention and deletion

Settings and cached digests stay in `chrome.storage.local` until you clear them in the extension or remove the extension. Removing the extension deletes its local storage.

## Children's privacy

HN Parallax is not directed at children under 13 and does not knowingly collect personal information from anyone.

## Not affiliated

HN Parallax is an independent project. It is not affiliated with, endorsed by, or sponsored by Y Combinator or Hacker News.

## Changes

Material changes to this policy are recorded in this file's git history. The current version is always at this URL.

## Contact

Questions or requests can be opened at https://github.com/majkeloess/hn-parallax/issues.
