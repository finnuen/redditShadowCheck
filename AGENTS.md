# AGENTS.md

## What this is

Reddit Shadowcheck is a Manifest V3 Chromium extension. It shows an inline status pill on the logged-in user's own Reddit comments on profile pages and live post threads. Each check fetches the comment permalink's logged-out HTML thread page (credentials omitted) and reads the target `shreddit-comment` element to decide whether the comment is visible or removed. There is no build step, no bundler, no service worker, and no third-party dependency.

## Run and check it

Load unpacked: `chrome://extensions` or `edge://extensions` → Developer mode → **Load unpacked** → select `reddit-shadowcheck/`.

```powershell
node --check reddit-shadowcheck/reddit-html.js
node --check reddit-shadowcheck/content.js
node --test tests/content.test.mjs
```

The test suite covers manifest shape, logged-out URL building, host/path rejection, removal-placeholder detection, fetch options, 429, 403, HTTP/read/network/timeout errors, and invalid inputs. Browser-side HTML parsing is covered by the fixtures below.

For a DOM smoke check without Reddit, serve the repository root with any static server and open:

- `tests/fixtures/modern-live.html` — nested live-thread comments, other users' comments, all five badge states, a fresh comment that gets its permalink after 2.5 s, and a click re-check at 5.5 s. It writes the requests it sent into `<pre id="report">` at 6.8 s.
- `tests/fixtures/old-live.html` — old Reddit live thread.
- `tests/fixtures/modern-profile.html` and `tests/fixtures/old-profile.html` — profile pages; each rewrites its path to `/user/alice/...` with `history.replaceState` so the profile branch runs.
- `tests/fixtures/edge-cases.html` — network-security block page, login wall, media-only comment and an empty public comment element.

These fixtures load `tests/fixtures/mock-reddit.js`, which replaces `window.fetch` with synthetic public thread pages, so they never contact Reddit.

## Where things live

- `reddit-shadowcheck/manifest.json` — MV3 manifest, matches, and permission declaration (`host_permissions` for `*.reddit.com`; `permissions` is empty). Loads `reddit-html.js` before `content.js`.
- `reddit-shadowcheck/reddit-html.js` — public-view checker. `publicPageUrl`, `checkPublicComment`, `classifyPublicHtml`, `collectComments` / `collectIncludingTemplates`, `findTargetComment`, `findBodyElement`, `isRemovedPlaceholder`, `bodyLooksRemoved`, and `pageProblem`. Exposes `RedditShadowcheckHtml` and also exports for Node tests.
- `reddit-shadowcheck/content.js` — DOM readers (`readModernProfileComment`, `readModernLiveComment`, `readOldComment`), badge UI, queue/rate limiting, observer, and SPA-safe record cleanup. Calls `RedditShadowcheckHtml.checkPublicComment` directly.
- `tests/content.test.mjs` — Node built-in test runner tests for the manifest and `reddit-html.js`.
- `tests/fixtures/` — browser smoke fixtures and `mock-reddit.js`.

## What must keep working

- Every public check fetches the ordinary thread page on `https://www.reddit.com` with `credentials: "omit"` and `Accept: text/html,application/xhtml+xml`. Never send the user's Reddit cookies to the public check. Do not go back to anonymous `.json`: Reddit closed it to logged-out clients in late 2026 and answers 403.
- `publicPageUrl` accepts only `reddit.com` / `*.reddit.com` URLs or paths and requires `/comments/`; do not let a page-supplied permalink turn the checker into an arbitrary URL fetcher.
- Raw Reddit HTML streams comments inside `<template>` blocks. `collectComments` must keep walking `template.content`, or every visible comment will look missing.
- Nested `shreddit-comment` elements contain their replies. Body and media lookups must stay scoped with `findOwn(..., "shreddit-comment")`, so a parent comment never reads a child's body or placeholder.
- A target missing from a valid thread page means `removed`. A block page, login wall, age/private gate, 404, unexpected empty page, network error, timeout or non-2xx response must stay `error` (or `ratelimited` for 429); never turn an error into a false `removed`.
- Removal placeholders recognized in the body: `[removed]`, `[deleted]`, `[Removed by moderator]`, `[Removed by Reddit]`, `Removed by moderator`, `Comment removed by moderator`, `This comment was removed...`, `Sorry, this comment has been removed`. Keep `isRemovedPlaceholder` and `bodyLooksRemoved` in sync with the fixtures.
- Content checks are sequential with at least `CHECK_INTERVAL_MS` (1000 ms) between them. Clicking a badge invalidates the in-flight result via `record.token` and moves that comment to the front of the queue.
- A comment record is keyed by its comment ID and owns one badge. A missing permalink on a freshly posted comment must not create a record; the observer retries when the attribute appears.
- On live threads, only comments whose `author` / `data-author` matches the detected logged-in username are checked. Profile pages check every comment on the profile.
- The extension must stay loadable with no build step and `permissions: []`.

## Recipes

### Add or change a badge state

1. Add the status string to `STATUS_TEXT`, both palettes in `PALETTES`, and `VALID_STATUSES` in `content.js`; update `buildTooltip` if it needs a special sentence.
2. Produce that status from `reddit-html.js` (`checkPublicComment` / `classifyPublicHtml`), keeping the `{ status, reason? }` response shape.
3. Add a page to `tests/fixtures/mock-reddit.js`, a comment to the relevant fixture, and cover the pure logic in `tests/content.test.mjs`.

### Change what Reddit DOM is recognized on the live page

Edit the matching `read*Comment` function in `content.js` first, then `scan()` if a new element type is needed. Keep the boundary selector passed to `findOwn` in sync so nested comments remain isolated. Add the new attribute name to the observer's `attributeFilter` if the element can gain it after insertion. Update `tests/fixtures/` with the new shape and run the smoke pages.

### Change what the public HTML check recognizes

Edit `reddit-html.js`. Comments live in `shreddit-comment` elements; the body is in `[slot="comment"]` (or `#t1_<id>-comment-rtjson-content`). Placeholder logic lives in `isRemovedPlaceholder` / `bodyLooksRemoved`; page-level failure logic lives in `pageProblem`. Add cases to `mock-reddit.js`, `edge-cases.html` and `tests/content.test.mjs`.

### Change the rate limit

`CHECK_INTERVAL_MS` in `content.js` is measured from the end of one response to the start of the next check. Keep it at or above 1000 ms.

## Marked ground

- `tests/fixtures/mock-reddit.js` is test-only and must never be copied into `reddit-shadowcheck/`.
- Do not add generated files, bundled output, or a build tool to `reddit-shadowcheck/`; it is loaded directly as source.
- `RELEASENOTE.md` is local-only review material if it ever appears; never commit it.
