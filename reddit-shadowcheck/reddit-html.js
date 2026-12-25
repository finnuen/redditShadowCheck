// reddit-html.js — public-view check against Reddit's logged-out HTML pages.
//
// Reddit closed anonymous .json access in late 2026 (it now answers 403
// "blocked by network security"), while the ordinary pages still load for a
// signed-out visitor. This file fetches those pages with credentials omitted
// and reads shreddit-comment / shreddit-profile-comment elements. Comments are
// streamed inside <template> blocks, so both the document and template
// contents are searched. It loads before content.js and exposes
// RedditShadowcheckHtml.

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.RedditShadowcheckHtml = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PUBLIC_ORIGIN = "https://www.reddit.com";
  const DEFAULT_TIMEOUT_MS = 20000;
  const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 10000;
  const DEFAULT_BLOCK_COOLDOWN_MS = 30000;
  const REMOVED_BY = "(?:a )?(?:moderator|mods?|automoderator|automod|reddit)";

  function normalizeId(value) {
    if (value === null || value === undefined) return "";
    let id = String(value).trim();
    if (!id) return "";
    if (id.startsWith("thing_t1_")) id = id.slice(9);
    else if (id.startsWith("t1_")) id = id.slice(3);
    else if (id.startsWith("comment-")) id = id.slice(8);
    return id.toLowerCase();
  }

  function normalizeText(value) {
    return String(value || "")
      .replace(/\u200b|\u200c|\u200d|\ufeff/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizePlaceholder(value) {
    return normalizeText(value)
      .toLowerCase()
      .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "")
      .replace(/[.!]+$/g, "")
      .trim();
  }

  function safeRedditUrl(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim();
    if (!text) return null;

    let url;
    try {
      url = new URL(text, `${PUBLIC_ORIGIN}/`);
    } catch {
      return null;
    }

    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.toLowerCase();
    if (host !== "reddit.com" && !host.endsWith(".reddit.com")) return null;
    return url;
  }

  // Turn a permalink into the canonical logged-out thread URL on www. Only
  // reddit.com hosts are accepted; the result never points at another site.
  function publicPageUrl(permalink) {
    const url = safeRedditUrl(permalink);
    if (!url) return null;

    let path = url.pathname.replace(/\/+$/, "");
    if (path.endsWith(".json")) path = path.slice(0, -5);
    if (!path.startsWith("/") || !path.includes("/comments/")) return null;

    return `${PUBLIC_ORIGIN}${path}/`;
  }

  // Strip the title slug and comment id to get the post URL shared by every
  // comment in the same thread. Reddit accepts /r/<sub>/comments/<postId>/.
  function threadUrlFromPermalink(permalink) {
    const pageUrl = publicPageUrl(permalink);
    if (!pageUrl) return null;
    let pathname;
    try {
      pathname = new URL(pageUrl).pathname;
    } catch {
      return null;
    }
    const match = /^(\/r\/[^/]+\/comments\/[^/]+\/|\/comments\/[^/]+\/)/.exec(pathname);
    if (!match) return null;
    return `${PUBLIC_ORIGIN}${match[1]}`;
  }

  // Canonical public profile comments URL, preserving only the sort controls
  // that affect which comments appear in the first page.
  function publicProfileUrl(pathname, search) {
    if (typeof pathname !== "string") return null;
    let path = pathname.replace(/^\/u\//i, "/user/").replace(/\/+$/, "");
    if (!path) return null;
    if (/^\/user\/[^/]+$/i.test(path)) path += "/comments";

    const match = /^(\/user\/[^/]+\/comments)(?:\/|$)/i.exec(path);
    if (!match) return null;

    const params = new URLSearchParams(search || "");
    const kept = new URLSearchParams();
    for (const key of ["sort", "t"]) {
      const value = params.get(key);
      if (value) kept.set(key, value);
    }
    const qs = kept.toString();
    return `${PUBLIC_ORIGIN}${match[1]}/${qs ? `?${qs}` : ""}`;
  }

  function idFromPermalink(href) {
    if (!href) return "";
    let pathname;
    try {
      pathname = new URL(href, `${PUBLIC_ORIGIN}/`).pathname;
    } catch {
      return "";
    }
    const parts = pathname.split("/").filter(Boolean);
    const commentIndex = parts.lastIndexOf("comment");
    if (commentIndex !== -1 && parts[commentIndex + 1]) {
      return normalizeId(parts[commentIndex + 1]);
    }
    const commentsIndex = parts.indexOf("comments");
    if (commentsIndex === -1) return "";
    if (parts.length >= commentsIndex + 4) {
      return normalizeId(parts[parts.length - 1]);
    }
    return "";
  }

  function isRemovedPlaceholder(text) {
    const t = normalizePlaceholder(text);
    if (!t) return false;
    if (/^\[?\s*(?:removed|deleted)\s*\]?$/.test(t)) return true;
    if (new RegExp(`^\\[?\\s*removed by ${REMOVED_BY}\\s*\\]?$`).test(t)) return true;
    if (new RegExp(`^\\[?\\s*comment removed by ${REMOVED_BY}\\s*\\]?$`).test(t)) return true;
    if (new RegExp(`^\\[?\\s*(?:this )?comment (?:was |has been )?(?:removed|deleted)(?: by ${REMOVED_BY})?\\s*\\]?$`).test(t)) return true;
    if (new RegExp(`^\\[?\\s*sorry,? this comment (?:was |has been )?(?:removed|deleted)(?: by ${REMOVED_BY})?\\s*\\]?$`).test(t)) return true;
    return false;
  }

  // Body slots occasionally carry a little UI text beside the placeholder.
  // These anchored forms accept that without matching a normal sentence that
  // merely mentions a removal.
  function bodyLooksRemoved(text) {
    if (isRemovedPlaceholder(text)) return true;
    const t = normalizePlaceholder(text);
    if (!t) return false;
    return (
      new RegExp(`^\\[?\\s*(?:this )?comment (?:was |has been )?(?:removed|deleted)\\b`).test(t) ||
      new RegExp(`^\\[?\\s*comment (?:was |has been )?(?:removed|deleted) by ${REMOVED_BY}\\b`).test(t) ||
      new RegExp(`^\\[?\\s*(?:removed|deleted) by ${REMOVED_BY}\\b`).test(t) ||
      new RegExp(`^\\[?\\s*sorry,? this comment (?:was |has been )?(?:removed|deleted)\\b`).test(t) ||
      /^\[(?:removed|deleted|removed by moderator|removed by reddit)\b/.test(t)
    );
  }

  function hasRemovedMarker(text) {
    const t = normalizeText(text).toLowerCase();
    if (!t) return false;
    return (
      /\[(?:removed|deleted)\]/.test(t) ||
      /\[ ?(?:removed|deleted) by (?:moderator|mods?|automoderator|automod|reddit) ?\]/.test(t) ||
      new RegExp(`\\bcomment (?:was |has been )?(?:removed|deleted)(?: by ${REMOVED_BY})?\\b`).test(t) ||
      new RegExp(`\\b(?:removed|deleted) by ${REMOVED_BY}\\b`).test(t)
    );
  }

  // Reddit streams comments inside <template> blocks, and querySelectorAll on
  // the document does not descend into template.content. Walk both.
  function collectIncludingTemplates(root, selector, out = []) {
    if (!root || typeof root.querySelectorAll !== "function") return out;
    for (const el of root.querySelectorAll(selector)) out.push(el);
    for (const template of root.querySelectorAll("template")) {
      if (template.content) collectIncludingTemplates(template.content, selector, out);
    }
    return out;
  }

  function collectComments(root, out = []) {
    return collectIncludingTemplates(root, "shreddit-comment", out);
  }

  // Nested comments contain their replies, so a plain querySelector can find a
  // child's metadata/body instead of the target's. Only accept nodes whose
  // nearest shreddit-comment ancestor is the target itself.
  function findOwn(el, selector, boundarySelector) {
    for (const match of el.querySelectorAll(selector)) {
      if (match.closest(boundarySelector) === el) return match;
    }
    return null;
  }

  function commentIdOf(el) {
    let id = normalizeId(el.getAttribute("thingid"));
    if (!id) id = normalizeId(el.getAttribute("id"));
    if (!id) id = idFromPermalink(el.getAttribute("permalink"));
    return id;
  }

  function profileCommentIdOf(el) {
    let id = normalizeId(el.getAttribute("comment-id"));
    if (!id) id = normalizeId(el.getAttribute("id"));
    if (!id) id = idFromPermalink(el.getAttribute("href") || el.getAttribute("permalink"));
    return id;
  }

  function findBodyElement(target, id) {
    const boundary = "shreddit-comment";
    const slot = findOwn(target, '[slot="comment"]', boundary);
    if (slot) return slot;

    if (id) {
      const expected = `t1_${id}-comment-rtjson-content`;
      for (const match of target.querySelectorAll('[id$="-comment-rtjson-content"]')) {
        if (match.id === expected && match.closest(boundary) === target) return match;
      }
    }
    return null;
  }

  function findTargetComment(doc, wantedId) {
    let fallback = null;
    for (const el of collectComments(doc)) {
      if (commentIdOf(el) !== wantedId) continue;
      if (!fallback) fallback = el;

      // If a page carries both a placeholder shell and the streamed comment,
      // prefer the one that actually has a body (a placeholder body counts).
      const body = findBodyElement(el, wantedId);
      if (body && normalizeText(body.textContent || "")) return el;
    }
    return fallback;
  }

  function ownCommentText(target) {
    const clone = target.cloneNode(true);
    for (const nested of clone.querySelectorAll("shreddit-comment")) nested.remove();
    for (const ignored of clone.querySelectorAll("script, style, noscript, template")) ignored.remove();
    return normalizeText(clone.textContent || "");
  }

  function hasMedia(target) {
    return !!findOwn(
      target,
      "img, video, picture, shreddit-media, gallery, [slot='media']",
      "shreddit-comment"
    );
  }

  function classifyTargetComment(target, id) {
    const bodyEl = findBodyElement(target, id);
    const bodyText = bodyEl ? normalizeText(bodyEl.textContent || "") : "";
    const ownText = ownCommentText(target);

    if (bodyText) {
      if (bodyLooksRemoved(bodyText)) {
        return { status: "removed", reason: "Public copy is marked removed" };
      }
      return { status: "visible", reason: "Found in the public thread" };
    }

    if (hasRemovedMarker(ownText) || target.hasAttribute("removed") || target.hasAttribute("deleted")) {
      return { status: "removed", reason: "Public copy is marked removed" };
    }
    if (hasMedia(target)) {
      return { status: "visible", reason: "Found in the public thread" };
    }
    if (!ownText) {
      return { status: "removed", reason: "Public comment has no body" };
    }
    return { status: "visible", reason: "Found in the public thread" };
  }

  function pageText(doc) {
    if (!doc || !doc.body) return "";
    const clone = doc.body.cloneNode(true);
    for (const ignored of clone.querySelectorAll("script, style, noscript, template")) ignored.remove();
    return normalizeText(clone.textContent || "");
  }

  function pathProblem(finalUrl) {
    let pathname = "";
    try {
      pathname = new URL(finalUrl || "", `${PUBLIC_ORIGIN}/`).pathname.toLowerCase();
    } catch {
      // A malformed final URL is handled by the page-text checks below.
    }
    if (/^\/(?:login|account\/login)(?:\/|$)/.test(pathname)) {
      return "Reddit asked for login instead of showing the public page";
    }
    return null;
  }

  function textProblem(text) {
    if (/you(?:'|’)?ve been blocked by network security|blocked by network security|whoa there,? pardner|access denied/.test(text)) {
      return "Reddit blocked the public page (network security)";
    }
    if (/log in to continue|login or register|you must (?:be )?log(?:ged)? in|sign in to reddit|please log in/.test(text)) {
      return "Reddit requires login to view this page";
    }
    if (/over 18|18\+|quarantine|this community is private|private community|must be 18|age.?gate/.test(text)) {
      return "Public page is age-gated or private";
    }
    if (/page not found|couldn't find that page|broken link|there doesn't seem to be anything here/.test(text)) {
      return "Public page not found";
    }
    return null;
  }

  function pageProblem(doc, finalUrl) {
    const pathIssue = pathProblem(finalUrl);
    if (pathIssue) return pathIssue;

    const hasPost =
      collectIncludingTemplates(doc, "shreddit-post").length > 0 ||
      !!doc.querySelector(".thing.link");
    if (hasPost) return null;

    const textIssue = textProblem(pageText(doc).toLowerCase());
    if (textIssue) return textIssue;
    if (collectComments(doc).length === 0) {
      return "Unexpected public page (no post found)";
    }
    return null;
  }

  function parseHtmlDocument(html, options = {}) {
    if (typeof html !== "string" || !html.trim()) {
      return { ok: false, reason: "Public page was empty" };
    }
    const Parser = options.DOMParserImpl || (typeof DOMParser === "function" ? DOMParser : null);
    if (!Parser) return { ok: false, reason: "HTML parser unavailable" };

    let doc;
    try {
      doc = new Parser().parseFromString(html, "text/html");
    } catch {
      return { ok: false, reason: "Could not parse public page" };
    }
    if (!doc || !doc.body) {
      return { ok: false, reason: "Could not parse public page" };
    }
    return { ok: true, doc };
  }

  function classifyPublicHtml(html, commentId, options = {}) {
    const wanted = normalizeId(commentId);
    if (!wanted) return { status: "error", reason: "Missing comment ID" };

    const parsed = parseHtmlDocument(html, options);
    if (!parsed.ok) return { status: "error", reason: parsed.reason };
    const { doc } = parsed;

    const problem = pageProblem(doc, options.finalUrl);
    if (problem) return { status: "error", reason: problem };

    const target = findTargetComment(doc, wanted);
    if (!target) {
      return { status: "removed", reason: "Not present in the public thread" };
    }
    return classifyTargetComment(target, wanted);
  }

  // Batch version for one thread. Only comments actually found on the page are
  // returned; absent ids are left unresolved so the caller can fall back to
  // the comment's focused permalink instead of calling a loaded-later comment
  // "removed".
  function classifyThreadHtml(html, commentIds, options = {}) {
    const ids = [...new Set(
      (Array.isArray(commentIds) ? commentIds : [commentIds])
        .map(normalizeId)
        .filter(Boolean)
    )];
    if (ids.length === 0) return { ok: false, status: "error", reason: "Missing comment ID" };

    const parsed = parseHtmlDocument(html, options);
    if (!parsed.ok) return { ok: false, status: "error", reason: parsed.reason };
    const { doc } = parsed;

    const problem = pageProblem(doc, options.finalUrl);
    if (problem) return { ok: false, status: "error", reason: problem };

    const results = {};
    for (const id of ids) {
      const target = findTargetComment(doc, id);
      if (!target) continue;
      results[id] = classifyTargetComment(target, id);
    }
    return { ok: true, results };
  }

  function profileCommentBody(el) {
    const selectors = [
      '[slot="comment"]',
      '[id*="-comment-rtjson-content"]',
      '[id*="-post-rtjson-content"]',
      ".md",
      "div.text-14",
      "p",
    ];
    for (const selector of selectors) {
      for (const match of el.querySelectorAll(selector)) {
        if (match.closest("shreddit-profile-comment") !== el) continue;
        const text = normalizeText(match.textContent || "");
        if (text) return text;
      }
    }
    return "";
  }

  // Profile batch only confirms comments that are clearly present with normal
  // bodies. Everything else is left for the focused permalink check, so a
  // truncated/paginated public profile can never create a false "removed".
  function classifyProfileHtml(html, options = {}) {
    const parsed = parseHtmlDocument(html, options);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    const { doc } = parsed;

    const pathIssue = pathProblem(options.finalUrl);
    if (pathIssue) return { ok: false, reason: pathIssue };

    const items = collectIncludingTemplates(doc, "shreddit-profile-comment");
    if (items.length === 0) {
      const textIssue = textProblem(pageText(doc).toLowerCase());
      if (textIssue) return { ok: false, reason: textIssue };
      return { ok: true, usable: false, visibleIds: [] };
    }

    const visibleIds = new Set();
    for (const el of items) {
      const id = profileCommentIdOf(el);
      if (!id) continue;
      const body = profileCommentBody(el);
      if (!body || bodyLooksRemoved(body)) continue;
      visibleIds.add(id);
    }

    return { ok: true, usable: true, visibleIds: [...visibleIds] };
  }

  function parseRetryAfter(response, fallbackMs) {
    const headers = response && response.headers;
    let raw = null;
    if (headers && typeof headers.get === "function") {
      try {
        raw = headers.get("Retry-After");
      } catch {
        raw = null;
      }
    }
    if (raw !== null && raw !== undefined && String(raw).trim() !== "") {
      const text = String(raw).trim();
      if (/^\d+$/.test(text)) {
        const seconds = Number(text);
        if (Number.isFinite(seconds)) return Math.min(Math.max(seconds * 1000, 1000), 60000);
      }
      const date = Date.parse(text);
      if (!Number.isNaN(date)) return Math.min(Math.max(date - Date.now(), 1000), 60000);
    }
    return fallbackMs;
  }

  async function fetchPublicPage(url, options = {}) {
    const fetchImpl = options.fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (!fetchImpl) return { ok: false, status: "error", reason: "Fetch unavailable" };

    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let response;
      try {
        response = await fetchImpl(url, {
          method: "GET",
          credentials: "omit",
          cache: "no-store",
          redirect: "follow",
          headers: { Accept: "text/html,application/xhtml+xml" },
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          return { ok: false, status: "error", reason: "Request timed out" };
        }
        return {
          ok: false,
          status: "error",
          reason: `Network error: ${error?.message || String(error)}`,
        };
      }

      if (response.status === 429) {
        return {
          ok: false,
          status: "ratelimited",
          reason: "HTTP 429 from Reddit",
          retryAfterMs: parseRetryAfter(response, DEFAULT_RATE_LIMIT_COOLDOWN_MS),
        };
      }
      if (response.status === 403) {
        return {
          ok: false,
          status: "error",
          reason: "Reddit blocked the public page (HTTP 403)",
          retryAfterMs: parseRetryAfter(response, DEFAULT_BLOCK_COOLDOWN_MS),
        };
      }
      if (!response.ok) {
        return { ok: false, status: "error", reason: `HTTP ${response.status}` };
      }

      let html;
      try {
        html = await response.text();
      } catch {
        if (controller.signal.aborted) {
          return { ok: false, status: "error", reason: "Request timed out" };
        }
        return { ok: false, status: "error", reason: "Could not read the public page" };
      }

      return { ok: true, html, finalUrl: response.url || url };
    } finally {
      clearTimeout(timer);
    }
  }

  function failureResult(page) {
    const result = { status: page.status || "error", reason: page.reason || "Check failed" };
    if (Number.isFinite(page.retryAfterMs) && page.retryAfterMs > 0) {
      result.retryAfterMs = page.retryAfterMs;
    }
    return result;
  }

  async function checkPublicComment(permalink, commentId, options = {}) {
    const url = publicPageUrl(permalink);
    if (!url) return { status: "error", reason: "Invalid Reddit permalink" };

    const wanted = normalizeId(commentId);
    if (!wanted) return { status: "error", reason: "Missing comment ID" };

    const page = await fetchPublicPage(url, options);
    if (!page.ok) return failureResult(page);

    return classifyPublicHtml(page.html, wanted, {
      finalUrl: page.finalUrl,
      DOMParserImpl: options.DOMParserImpl,
    });
  }

  async function checkPublicThread(threadUrl, commentIds, options = {}) {
    const url = safeRedditUrl(threadUrl);
    if (!url) return { ok: false, status: "error", reason: "Invalid thread URL" };
    if (url.origin !== PUBLIC_ORIGIN) {
      return { ok: false, status: "error", reason: "Invalid thread URL" };
    }

    const page = await fetchPublicPage(url.href, options);
    if (!page.ok) {
      return {
        ok: false,
        status: page.status,
        reason: page.reason,
        ...(Number.isFinite(page.retryAfterMs) ? { retryAfterMs: page.retryAfterMs } : {}),
      };
    }

    return classifyThreadHtml(page.html, commentIds, {
      finalUrl: page.finalUrl,
      DOMParserImpl: options.DOMParserImpl,
    });
  }

  async function checkPublicProfile(profileUrl, options = {}) {
    const url = safeRedditUrl(profileUrl);
    if (!url) return { ok: false, status: "error", reason: "Invalid profile URL" };
    if (url.origin !== PUBLIC_ORIGIN) {
      return { ok: false, status: "error", reason: "Invalid profile URL" };
    }

    const page = await fetchPublicPage(url.href, options);
    if (!page.ok) {
      return {
        ok: false,
        status: page.status,
        reason: page.reason,
        ...(Number.isFinite(page.retryAfterMs) ? { retryAfterMs: page.retryAfterMs } : {}),
      };
    }

    const classified = classifyProfileHtml(page.html, {
      finalUrl: page.finalUrl,
      DOMParserImpl: options.DOMParserImpl,
    });
    if (!classified.ok) {
      return { ok: false, status: "error", reason: classified.reason };
    }
    return { ok: true, usable: classified.usable, visibleIds: classified.visibleIds };
  }

  return {
    PUBLIC_ORIGIN,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_RATE_LIMIT_COOLDOWN_MS,
    DEFAULT_BLOCK_COOLDOWN_MS,
    normalizeId,
    normalizeText,
    normalizePlaceholder,
    publicPageUrl,
    threadUrlFromPermalink,
    publicProfileUrl,
    idFromPermalink,
    isRemovedPlaceholder,
    bodyLooksRemoved,
    hasRemovedMarker,
    collectIncludingTemplates,
    collectComments,
    findTargetComment,
    findBodyElement,
    ownCommentText,
    classifyPublicHtml,
    classifyThreadHtml,
    classifyProfileHtml,
    fetchPublicPage,
    checkPublicComment,
    checkPublicThread,
    checkPublicProfile,
  };
});
