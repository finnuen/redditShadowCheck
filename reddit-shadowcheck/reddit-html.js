// reddit-html.js — public-view check against Reddit's logged-out HTML thread page.
//
// Reddit closed anonymous .json access in late 2026 (it now answers 403
// "blocked by network security"), while the ordinary thread page still loads
// for a signed-out visitor. This file fetches that page with credentials
// omitted and reads the target shreddit-comment element. Comments are streamed
// inside <template> blocks, so both the document and template contents are
// searched. It loads before content.js and exposes RedditShadowcheckHtml.

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.RedditShadowcheckHtml = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PUBLIC_ORIGIN = "https://www.reddit.com";
  const DEFAULT_TIMEOUT_MS = 20000;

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

  // Turn a permalink into the canonical logged-out thread URL on www. Only
  // reddit.com hosts are accepted; the result never points at another site.
  function publicPageUrl(permalink) {
    if (typeof permalink !== "string") return null;
    const raw = permalink.trim();
    if (!raw) return null;

    let url;
    try {
      url = new URL(raw, `${PUBLIC_ORIGIN}/`);
    } catch {
      return null;
    }

    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = url.hostname.toLowerCase();
    if (host !== "reddit.com" && !host.endsWith(".reddit.com")) return null;

    let path = url.pathname.replace(/\/+$/, "");
    if (path.endsWith(".json")) path = path.slice(0, -5);
    if (!path.startsWith("/") || !path.includes("/comments/")) return null;

    return `${PUBLIC_ORIGIN}${path}/`;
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

  const REMOVED_BY = "(?:a )?(?:moderator|mods?|automoderator|automod|reddit)";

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

  function pageText(doc) {
    if (!doc || !doc.body) return "";
    const clone = doc.body.cloneNode(true);
    for (const ignored of clone.querySelectorAll("script, style, noscript, template")) ignored.remove();
    return normalizeText(clone.textContent || "");
  }

  function pageProblem(doc, finalUrl) {
    let pathname = "";
    try {
      pathname = new URL(finalUrl || "", `${PUBLIC_ORIGIN}/`).pathname.toLowerCase();
    } catch {
      // A malformed final URL is handled by the page-text checks below.
    }
    if (/^\/(?:login|account\/login)(?:\/|$)/.test(pathname)) {
      return "Reddit asked for login instead of showing the public page";
    }

    const hasPost =
      collectIncludingTemplates(doc, "shreddit-post").length > 0 ||
      !!doc.querySelector(".thing.link");
    if (hasPost) return null;

    const text = pageText(doc).toLowerCase();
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
    if (collectComments(doc).length === 0) {
      return "Unexpected public page (no post found)";
    }
    return null;
  }

  function classifyPublicHtml(html, commentId, options = {}) {
    const wanted = normalizeId(commentId);
    if (!wanted) return { status: "error", reason: "Missing comment ID" };
    if (typeof html !== "string" || !html.trim()) {
      return { status: "error", reason: "Public page was empty" };
    }

    const Parser = options.DOMParserImpl || (typeof DOMParser === "function" ? DOMParser : null);
    if (!Parser) return { status: "error", reason: "HTML parser unavailable" };

    let doc;
    try {
      doc = new Parser().parseFromString(html, "text/html");
    } catch {
      return { status: "error", reason: "Could not parse public page" };
    }
    if (!doc || !doc.body) {
      return { status: "error", reason: "Could not parse public page" };
    }

    const problem = pageProblem(doc, options.finalUrl);
    if (problem) return { status: "error", reason: problem };

    const target = findTargetComment(doc, wanted);
    if (!target) {
      return { status: "removed", reason: "Not present in the public thread" };
    }

    const bodyEl = findBodyElement(target, wanted);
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

  async function checkPublicComment(permalink, commentId, options = {}) {
    const url = publicPageUrl(permalink);
    if (!url) return { status: "error", reason: "Invalid Reddit permalink" };

    const wanted = normalizeId(commentId);
    if (!wanted) return { status: "error", reason: "Missing comment ID" };

    const fetchImpl = options.fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (!fetchImpl) return { status: "error", reason: "Fetch unavailable" };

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
          return { status: "error", reason: "Request timed out" };
        }
        return {
          status: "error",
          reason: `Network error: ${error?.message || String(error)}`,
        };
      }

      if (response.status === 429) {
        return { status: "ratelimited", reason: "HTTP 429 from Reddit" };
      }
      if (response.status === 403) {
        return { status: "error", reason: "Reddit blocked the public page (HTTP 403)" };
      }
      if (!response.ok) {
        return { status: "error", reason: `HTTP ${response.status}` };
      }

      let html;
      try {
        html = await response.text();
      } catch {
        if (controller.signal.aborted) {
          return { status: "error", reason: "Request timed out" };
        }
        return { status: "error", reason: "Could not read the public page" };
      }

      return classifyPublicHtml(html, wanted, {
        finalUrl: response.url || url,
        DOMParserImpl: options.DOMParserImpl,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    PUBLIC_ORIGIN,
    DEFAULT_TIMEOUT_MS,
    normalizeId,
    normalizeText,
    normalizePlaceholder,
    publicPageUrl,
    idFromPermalink,
    isRemovedPlaceholder,
    bodyLooksRemoved,
    hasRemovedMarker,
    collectComments,
    collectIncludingTemplates,
    findTargetComment,
    findBodyElement,
    ownCommentText,
    classifyPublicHtml,
    checkPublicComment,
  };
});
