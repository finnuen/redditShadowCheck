# Reddit Shadowcheck

A small Manifest V3 extension for Chromium browsers (Chrome, Edge, Brave) that puts a status pill on your own Reddit comments, so you can tell whether a comment is publicly visible or has been silently removed without opening an incognito window.

## Load it

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `reddit-shadowcheck` folder in this project:
   `E:\User\Documents\Opencode\redditCommentCheck\reddit-shadowcheck`
4. Reload any open Reddit tabs.

There is no build step and no toolbar popup. Once loaded, badges appear on:

- your profile comments at `https://www.reddit.com/user/<you>/comments/` (and `old.reddit.com`)
- live post threads where you have commented, at `https://www.reddit.com/r/.../comments/...` (and `old.reddit.com`)

Only your own comments are checked on live threads. On profile pages every comment belongs to the profile being viewed, so all of them are checked.

## Badges

| Badge | Meaning |
| --- | --- |
| `Checking…` | Waiting in the queue or the check is in flight. |
| `● Visible` | The logged-out public thread contains the comment with a normal body. |
| `● Removed` | The comment is missing from the public thread, or its public copy shows `[removed]`, `[deleted]`, `Removed by moderator`, or a similar removal placeholder. |
| `Rate limited` | Reddit answered HTTP 429. Wait a little, then click the badge to retry. |
| `Check failed` | A block page, login/age gate, network error, another HTTP error, or an unreadable page. Hover the badge for the reason. |

Click any badge to re-check that comment. It moves to the front of the queue and shows `Checking…` again. Hovering a badge also shows why it has its current state.

## How it works

1. `content.js` finds comment cards on the page and reads each comment's ID and permalink.
2. `reddit-html.js` fetches the comment's ordinary thread page on `https://www.reddit.com` with `credentials: "omit"`, so no Reddit session cookies are sent. That is the same public page an anonymous visitor gets.
3. Reddit streams comments inside `<template>` blocks, so the parser walks both the document and template contents looking for the target `shreddit-comment` element by its `t1_<id>`.
4. It reads only that comment's own body, not a nested reply's:
   - removal placeholder in the body, or target missing from a valid thread → `removed`
   - normal body text, or a media-only body → `visible`
   - HTTP 429 → `ratelimited`
   - block page, login/age gate, HTTP error, timeout, unreadable page → `error`
5. Checks run one at a time with at least one second between them, so a page full of comments does not turn into a request storm. Clicking a badge re-queues that comment at the front.

Freshly posted comments that do not have a permalink yet are left alone until Reddit attaches one; the observer retries on later DOM changes.

### Why HTML instead of `.json`?

Reddit closed anonymous `.json` access in late 2026: a logged-out request now gets HTTP 403 ("blocked by network security") even though the ordinary thread page still loads for a signed-out visitor. Version 1.0 used the `.json` route and therefore showed `Check failed` for every comment. Version 1.1 reads the logged-out HTML page instead.

## Limits and privacy

- The extension has no permissions, no storage, and no analytics. The only network request is the anonymous GET to `reddit.com` described above.
- Reddit can still block a request, rate-limit it, show a login/age gate, or change its HTML. When that happens the badge reports `Rate limited` or `Check failed` with the reason in its tooltip; it never guesses `Visible` or `Removed`.
- The extension covers the `www.reddit.com` and `old.reddit.com` URLs listed in `manifest.json`. Other Reddit front ends are not included.
- Not affiliated with Reddit.

## Development

Requirements: Node.js for the tests. No npm install is needed.

```powershell
node --check reddit-shadowcheck/reddit-html.js
node --check reddit-shadowcheck/content.js
node --test tests/content.test.mjs
```

The browser-side fixtures in `tests/fixtures/` use a mock `fetch` that returns synthetic public thread pages, so badge placement, the queue, re-checks, nested comments, removal placeholders, block/login pages, template-wrapped comments and old/new Reddit DOM shapes can be exercised without contacting Reddit. Serve the repository root with any static file server and open a fixture; the live-thread fixture runs its fresh-comment and click-recheck timers over about seven seconds.

Version: `1.1`. No GitHub release has been cut yet; there is no release download page to link to at the moment.
