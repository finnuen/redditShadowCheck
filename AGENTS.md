# AGENTS.md

## What this is

Reddit Shadowcheck is a Manifest V3 Chromium extension. It shows an inline status pill on the logged-in user's own Reddit comments on profile pages and live post threads. Checks use logged-out HTML pages (credentials omitted) and read `shreddit-comment` / `shreddit-profile-comment` elements. Comments sharing a post are batched into one thread fetch, the first page of profile comments is pre-confirmed with one profile fetch, successful results are cached briefly, and 429/block responses stop and pause the queue. There is no build step, no bundler, no service worker, and no third-party dependency.

## Run and check it

Load unpacked: `chrome://extensions` or `edge://extensions` → Developer mode → **Load unpacked** → select `reddit-shadowcheck/`.

```powershell
node --check reddit-shadowcheck/reddit-html.js
node --check reddit-shadowcheck/content.js
node --test tests/content.test.mjs
```

The test suite covers manifest shape, URL building, thread/profile URL canonicalization, host/path rejection, removal-placeholder detection, fetch options, 429/403 cooldowns, Retry-After parsing, HTTP/read/network/timeout errors, and invalid inputs. Browser-side HTML parsing, batching, fallback and queue stop behavior are covered by the fixtures below.

For a DOM smoke check without Reddit, serve the repository root with any static server and open:

- `tests/fixtures/modern-live.html` — two own comments in one thread resolve through one batched `post1` fetch; a separate 500, 429 (with `Retry-After: 1`), fresh comment and click re-check follow. The `<pre id="report">` at 6.8 s lists every request sent.
- `tests/fixtures/old-live.html` — old Reddit live thread; batch resolves `ovis1`/`orem1`, absent `oerr1` falls back to its permalink and gets the 500.
- `tests/fixtures/modern-profile.html` and `tests/fixtures/old-profile.html` — profile pages; each rewrites its path to `/user/alice/comments/`. One `comments` profile fetch confirms the visible comments; the absent one falls back to its permalink. `<pre id="profile-report">` lists the requests.
- `tests/fixtures/edge-cases.html` — media-only, empty public element, login wall, network-security block, and a queued comment after the block that must **not** be fetched. `<pre id="edge-report">` lists the requests.

These fixtures load `tests/fixtures/mock-reddit.js`, which replaces `window.fetch` with synthetic public pages keyed by the last URL path segment, so they never contact Reddit.

## Where things live

- `reddit-shadowcheck/manifest.json` — MV3 manifest, matches, and permission declaration (`host_permissions` for `*.reddit.com`; `permissions` is empty). Loads `reddit-html.js` before `content.js`.
- `reddit-shadowcheck/reddit-html.js` — public-view fetching and parsing. `publicPageUrl`, `threadUrlFromPermalink`, `publicProfileUrl`, `checkPublicComment`, `checkPublicThread`, `checkPublicProfile`, `classifyPublicHtml`, `classifyThreadHtml`, `classifyProfileHtml`, `collectIncludingTemplates`, `findTargetComment`, `findBodyElement`, `isRemovedPlaceholder`, `bodyLooksRemoved`, `pageProblem`, and `fetchPublicPage`. Exposes `RedditShadowcheckHtml` and exports for Node tests.
- `reddit-shadowcheck/content.js` — DOM readers (`readModernProfileComment`, `readModernLiveComment`, `readOldComment`), badge UI, queue/rate limiting, thread batching, profile batch, thread/profile caches, cooldown/queue stop, observer, and SPA-safe record cleanup.
- `tests/content.test.mjs` — Node built-in test runner tests for the manifest and `reddit-html.js`.
- `tests/fixtures/` — browser smoke fixtures and `mock-reddit.js`.

## What must keep working

- Every public check fetches an ordinary page on `https://www.reddit.com` with `credentials: "omit"` and `Accept: text/html,application/xhtml+xml`. Never send the user's Reddit cookies to the public check. Do not go back to anonymous `.json`: Reddit closed it to logged-out clients in late 2026 and answers 403.
- URL helpers accept only `reddit.com` / `*.reddit.com` inputs and require the right path shape (`/comments/` for threads, `/user/<name>/comments/` for profiles); do not let a page-supplied permalink turn the checker into an arbitrary URL fetcher.
- Raw Reddit HTML streams comments inside `<template>` blocks. `collectIncludingTemplates` must keep walking `template.content`, or every visible comment will look missing.
- Nested `shreddit-comment` elements contain their replies. Body and media lookups must stay scoped with `findOwn(..., "shreddit-comment")`, so a parent comment never reads a child's body or placeholder.
- **Focused check (`classifyPublicHtml`):** a target missing from a valid focused thread page means `removed`. A block page, login wall, age/private gate, 404, unexpected empty page, network error, timeout or non-2xx response must stay `error` (or `ratelimited` for 429); never turn an error into a false `removed`.
- **Thread batch (`classifyThreadHtml` / `checkPublicThread`):** only return results for ids actually found on the page. Absent ids are unresolved and must fall back to the focused permalink check, because a bare thread page may not have loaded a deep/older comment.
- **Profile batch (`classifyProfileHtml` / `checkPublicProfile`):** only confirms comments clearly present with a non-placeholder body among the first `PROFILE_BATCH_LIMIT` (25) profile comments. Everything absent or unclear falls back to focused checks; a failed/unusable profile page is never treated as "all removed".
- Removal placeholders recognized in the body: `[removed]`, `[deleted]`, `[Removed by moderator]`, `[Removed by Reddit]`, `Removed by moderator`, `Removed by AutoModerator`, `Comment removed by moderator`, `This comment was removed/deleted...`, `Sorry, this comment has been removed`. Keep `isRemovedPlaceholder` and `bodyLooksRemoved` in sync with the fixtures.
- Requests stay sequential with at least `CHECK_INTERVAL_MS` (1000 ms) measured from the end of one response to the start of the next. Never run requests concurrently.
- Successful (`visible`/`removed`) results are cached per thread for `CACHE_TTL_MS` (30 s); profile results are cached for the same TTL. Errors/429s are never cached. Clicking a badge sets `forceFresh`, bypasses both caches, invalidates any in-flight result via `record.token`, and moves that comment to the front of the queue.
- On a 429 or a block (`blocked` / `HTTP 403`), `applyCooldown` pauses the queue (10 s / 30 s, or `Retry-After`) and `stopQueueWith` marks all waiting badges `Rate limited` / `Check failed` instead of retrying each one. A click made while a request is in flight stays queued. Other errors (500, network, login wall, age gate) stay scoped to that comment.
- A comment record is keyed by its comment ID and owns one badge. A missing permalink on a freshly posted comment must not create a record; the observer retries when the attribute appears.
- On live threads, only comments whose `author` / `data-author` matches the detected logged-in username are checked. Profile pages check every comment on the profile.
- The extension must stay loadable with no build step and `permissions: []`.

## Recipes

### Add or change a badge state

1. Add the status string to `STATUS_TEXT`, both palettes in `PALETTES`, and `VALID_STATUSES` in `content.js`; update `buildTooltip` if it needs a special sentence.
2. Produce that status from `reddit-html.js` (`fetchPublicPage` / `checkPublicComment` / batch classifiers), keeping the `{ status, reason? }` response shape.
3. Add a page to `tests/fixtures/mock-reddit.js`, a comment to the relevant fixture, and cover the pure logic in `tests/content.test.mjs`.

### Change what Reddit DOM is recognized on the live page

Edit the matching `read*Comment` function in `content.js` first, then `scan()` if a new element type is needed. Keep the boundary selector passed to `findOwn` in sync so nested comments remain isolated. Add the new attribute name to the observer's `attributeFilter` if the element can gain it after insertion. Update `tests/fixtures/` with the new shape and run the smoke pages.

### Change what the public HTML check recognizes

Edit `reddit-html.js`. Thread comments live in `shreddit-comment` elements with the body in `[slot="comment"]` (or `#t1_<id>-comment-rtjson-content`); profile comments live in `shreddit-profile-comment` with `comment-id` and a body in `[slot="comment"]`, `[id*="-post-rtjson-content"]`, `.md`, `div.text-14` or `p`. Placeholder logic lives in `isRemovedPlaceholder` / `bodyLooksRemoved`; page-level failure logic lives in `pathProblem` / `textProblem` / `pageProblem`. Add cases to `mock-reddit.js`, `edge-cases.html` and `tests/content.test.mjs`.

### Change batching, caching or cooldowns

- `PROFILE_BATCH_LIMIT` — how many profile comments may use the public profile batch.
- `CACHE_TTL_MS` — thread and profile result cache lifetime.
- `RATE_LIMIT_COOLDOWN_MS` / `BLOCK_COOLDOWN_MS` — fallback pause when Reddit gives no `Retry-After`.
- `runThreadBatch`, `runSingleCheck`, `applyProfileBatch`, `stopQueueWith` — the queue worker in `content.js`. Keep all requests sequential and keep the focused-permalink fallback for anything a batch could not confirm.

## Marked ground

- `tests/fixtures/mock-reddit.js` is test-only and must never be copied into `reddit-shadowcheck/`.
- Do not add generated files, bundled output, or a build tool to `reddit-shadowcheck/`; it is loaded directly as source.
- `RELEASENOTE.md` is local-only review material if it ever appears; never commit it.
