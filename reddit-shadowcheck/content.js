// content.js — Reddit Shadowcheck.
//
// Finds the logged-in user's comments on profile pages and live post threads,
// checks each permalink against Reddit's logged-out HTML thread page (via
// reddit-html.js, loaded first), and mounts a small clickable status pill
// beside the comment metadata.

(() => {
  "use strict";

  const publicCheck = globalThis.RedditShadowcheckHtml;
  const CHECK_INTERVAL_MS = 1000;
  const CACHE_TTL_MS = 30000;
  const PROFILE_BATCH_LIMIT = 25;
  const RATE_LIMIT_COOLDOWN_MS = 10000;
  const BLOCK_COOLDOWN_MS = 30000;
  const MAX_THREAD_CACHE_ENTRIES = 100;
  const MAX_PROFILE_CACHE_ENTRIES = 10;
  const SCAN_DELAY_MS = 120;
  const BADGE_CLASS = "rsc-badge";
  const VALID_STATUSES = new Set(["visible", "removed", "ratelimited", "error"]);

  const STATUS_TEXT = {
    pending: "Checking…",
    visible: "● Visible",
    removed: "● Removed",
    ratelimited: "Rate limited",
    error: "Check failed",
  };

  const PALETTES = {
    light: {
      pending: { bg: "rgba(128, 128, 128, 0.16)", fg: "#4b5563", border: "rgba(107, 114, 128, 0.35)" },
      visible: { bg: "rgba(34, 197, 94, 0.16)", fg: "#15803d", border: "rgba(22, 163, 74, 0.38)" },
      removed: { bg: "rgba(239, 68, 68, 0.14)", fg: "#b91c1c", border: "rgba(220, 38, 38, 0.38)" },
      ratelimited: { bg: "rgba(245, 158, 11, 0.18)", fg: "#b45309", border: "rgba(217, 119, 6, 0.42)" },
      error: { bg: "rgba(156, 163, 175, 0.18)", fg: "#4b5563", border: "rgba(107, 114, 128, 0.32)" },
    },
    dark: {
      pending: { bg: "rgba(156, 163, 175, 0.20)", fg: "#d1d5db", border: "rgba(156, 163, 175, 0.38)" },
      visible: { bg: "rgba(34, 197, 94, 0.20)", fg: "#86efac", border: "rgba(74, 222, 128, 0.42)" },
      removed: { bg: "rgba(239, 68, 68, 0.22)", fg: "#fca5a5", border: "rgba(248, 113, 113, 0.48)" },
      ratelimited: { bg: "rgba(245, 158, 11, 0.22)", fg: "#fcd34d", border: "rgba(251, 191, 36, 0.48)" },
      error: { bg: "rgba(156, 163, 175, 0.20)", fg: "#d1d5db", border: "rgba(156, 163, 175, 0.34)" },
    },
  };

  // commentId -> record. A record owns one badge and at most one queued check.
  const records = new Map();
  const queue = [];
  const threadCache = new Map(); // threadUrl -> { at, results: Map<id, result> }
  const profileCache = new Map(); // profileUrl -> { at, usable, visibleIds: Set }
  let busy = false;
  let lastCheckFinishedAt = 0;
  let cooldownUntil = 0;
  let scanPending = false;
  let darkTheme = false;

  function normalizeId(value) {
    if (value === null || value === undefined) return "";
    let id = String(value).trim();
    if (!id) return "";
    if (id.startsWith("thing_t1_")) id = id.slice(9);
    else if (id.startsWith("t1_")) id = id.slice(3);
    else if (id.startsWith("comment-")) id = id.slice(8);
    return id.toLowerCase();
  }

  function normalizeUsername(value) {
    if (typeof value !== "string") return "";
    let name = value.trim();
    if (name.toLowerCase().startsWith("u/")) name = name.slice(2);
    return name.trim().toLowerCase();
  }

  function getUsername() {
    const app = document.querySelector("shreddit-app");
    const modern = normalizeUsername(app ? app.getAttribute("username") : "");
    if (modern && modern !== "login or register") return modern;

    const ignored = new Set(["login or register", "login", "register", "logout"]);
    for (const anchor of document.querySelectorAll(".user a")) {
      const name = normalizeUsername(anchor.textContent || "");
      if (name && !ignored.has(name)) return name;
    }
    return "";
  }

  function isProfilePage() {
    return /^\/(?:user|u)\/[^/]+/i.test(location.pathname);
  }

  // Query only nodes that belong to this comment, not to a nested comment
  // inside it. Live-thread shreddit-comment and old-reddit .thing.comment
  // elements both contain their child comments.
  function findOwn(el, selector, boundarySelector) {
    for (const match of el.querySelectorAll(selector)) {
      if (match.closest(boundarySelector) === el) return match;
    }
    return null;
  }

  function idFromPermalink(href) {
    if (!href) return "";
    let pathname;
    try {
      pathname = new URL(href, location.href).pathname;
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
    // /r/<sub>/comments/<postId>/<slug>/<commentId>/
    if (parts.length >= commentsIndex + 4) {
      return normalizeId(parts[parts.length - 1]);
    }
    return "";
  }

  function findPermalink(el, boundarySelector) {
    const attr = el.getAttribute("permalink");
    if (attr) return attr;

    const selectors = [
      '[slot="commentMeta"] a[href*="/comments/"]',
      '[slot="commentMeta"] a[href*="/comment/"]',
      'header a[href*="/comments/"]',
      'header a[href*="/comment/"]',
      'a[href*="/comment/"]',
      'a[href*="/comments/"]',
    ];
    for (const selector of selectors) {
      const anchor = findOwn(el, selector, boundarySelector);
      const href = anchor ? anchor.getAttribute("href") : "";
      if (href) return href;
    }
    return null;
  }

  function readModernProfileComment(el) {
    const boundary = "shreddit-profile-comment, shreddit-comment";
    const permalink = findPermalink(el, boundary);
    const fromPermalink = idFromPermalink(permalink);

    let id = normalizeId(el.getAttribute("comment-id"));
    if (!id) id = fromPermalink || normalizeId(el.id);
    if (!id) return null;

    const mount = findOwn(el, "div, header", boundary) || el;
    return { id, permalink, el, mount };
  }

  function readModernLiveComment(el, username) {
    if (!username) return null;
    const author = normalizeUsername(el.getAttribute("author"));
    if (author !== username) return null;

    const boundary = "shreddit-comment";
    const permalink = findPermalink(el, boundary);
    const fromPermalink = idFromPermalink(permalink);

    let id = normalizeId(el.getAttribute("thingid"));
    if (!id) id = fromPermalink || normalizeId(el.id);
    if (!id) return null;

    const mount =
      findOwn(el, '[slot="commentMeta"]', boundary) ||
      findOwn(el, "header", boundary) ||
      el;
    return { id, permalink, el, mount };
  }

  function readOldComment(el, username, profilePage) {
    if (!profilePage) {
      const author = normalizeUsername(el.getAttribute("data-author"));
      if (!username || author !== username) return null;
    }

    const boundary = ".thing.comment";
    const permalink =
      el.getAttribute("data-permalink") || findPermalink(el, boundary);
    const fromPermalink = idFromPermalink(permalink);

    let id = normalizeId(el.getAttribute("data-fullname"));
    if (!id) id = fromPermalink || normalizeId(el.id);
    if (!id) return null;

    const mount = findOwn(el, ".tagline", boundary) || el;
    return { id, permalink, el, mount };
  }

  function scan() {
    scanPending = false;
    if (!document.body) return;

    refreshTheme();
    pruneDisconnectedRecords();

    const profilePage = isProfilePage();
    const username = getUsername();
    const comments = [];

    if (profilePage) {
      for (const el of document.querySelectorAll("shreddit-profile-comment")) {
        const comment = readModernProfileComment(el);
        if (comment) comments.push(comment);
      }
      for (const el of document.querySelectorAll(".thing.comment")) {
        const comment = readOldComment(el, username, true);
        if (comment) comments.push(comment);
      }
    } else if (username) {
      for (const el of document.querySelectorAll("shreddit-comment")) {
        const comment = readModernLiveComment(el, username);
        if (comment) comments.push(comment);
      }
      for (const el of document.querySelectorAll(".thing.comment")) {
        const comment = readOldComment(el, username, false);
        if (comment) comments.push(comment);
      }
    }

    if (profilePage) {
      // Only the first page of profile comments is eligible for the public
      // profile batch. Anything loaded later falls back to focused checks.
      for (let index = 0; index < comments.length; index += 1) {
        comments[index].profileRank = index;
      }
    }

    for (const comment of comments) handleComment(comment);
  }

  function pruneDisconnectedRecords() {
    for (const [id, record] of records) {
      if (record.el.isConnected) continue;
      records.delete(id);
      if (record.badge && record.badge.isConnected) record.badge.remove();
    }
  }

  function handleComment({ id, permalink, el, mount, profileRank }) {
    let record = records.get(id);

    if (record) {
      if (record.el !== el) {
        // Same ID in a second live element: keep the badge on the first one.
        if (record.el.isConnected) return;
        if (record.badge && record.badge.isConnected) record.badge.remove();
        records.delete(id);
        record = null;
      } else {
        record.mount = mount;
        if (!record.badge) {
          createBadge(record, mount);
          applyStatus(record);
        } else if (!record.badge.isConnected || record.badge.parentElement !== mount) {
          mount.appendChild(record.badge);
        }
        return;
      }
    }

    // Freshly posted comments can appear before Reddit attaches a permalink.
    // Do not create a record yet; a later scan will pick them up once it exists.
    if (!permalink) return;

    record = {
      id,
      permalink,
      el,
      mount,
      badge: null,
      status: "pending",
      reason: "",
      token: 0,
      inQueue: false,
      forceFresh: false,
      skipThreadBatch: false,
      profileEligible: typeof profileRank === "number" && profileRank < PROFILE_BATCH_LIMIT,
      profileBatchTried: false,
    };
    records.set(id, record);
    createBadge(record, mount);
    applyStatus(record);
    enqueue(record, false);
  }

  function createBadge(record, mount) {
    const badge = document.createElement("span");
    badge.className = BADGE_CLASS;
    badge.setAttribute("role", "button");
    badge.setAttribute("tabindex", "0");
    badge.dataset.rscCommentId = record.id;

    badge.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      recheck(record);
    });
    badge.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      recheck(record);
    });

    record.badge = badge;
    mount.appendChild(badge);
  }

  function buildTooltip(record) {
    const suffix = " Click to re-check.";
    switch (record.status) {
      case "pending":
        return "Checking public visibility…";
      case "visible":
        return `Publicly visible.${suffix}`;
      case "removed":
        return `Not publicly visible${record.reason ? ` (${record.reason})` : ""}.${suffix}`;
      case "ratelimited":
        return `Reddit rate-limited the check (HTTP 429).${suffix}`;
      default:
        return `Check failed${record.reason ? `: ${record.reason}` : ""}.${suffix}`;
    }
  }

  function applyStatus(record) {
    const badge = record.badge;
    if (!badge) return;

    const status = STATUS_TEXT[record.status] ? record.status : "error";
    const palette = PALETTES[darkTheme ? "dark" : "light"][status];
    const text = STATUS_TEXT[status];

    badge.textContent = text;
    badge.dataset.rscStatus = status;
    badge.title = buildTooltip(record);
    badge.setAttribute("aria-label", `${text.replace("● ", "")}. Click to re-check.`);

    const s = badge.style;
    s.cssText = "";
    s.display = "inline-flex";
    s.alignItems = "center";
    s.justifyContent = "center";
    s.verticalAlign = "middle";
    s.boxSizing = "border-box";
    s.width = "auto";
    s.height = "auto";
    s.minWidth = "0";
    s.minHeight = "0";
    s.maxWidth = "none";
    s.float = "none";
    s.clear = "none";
    s.overflow = "visible";
    s.padding = "2px 8px";
    s.marginLeft = "8px";
    s.borderRadius = "999px";
    s.border = `1px solid ${palette.border}`;
    s.backgroundColor = palette.bg;
    s.backgroundImage = "none";
    s.boxShadow = "none";
    s.color = palette.fg;
    s.fontFamily = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    s.fontSize = "11px";
    s.fontStyle = "normal";
    s.fontWeight = "600";
    s.lineHeight = "16px";
    s.whiteSpace = "nowrap";
    s.textAlign = "center";
    s.textTransform = "none";
    s.textDecoration = "none";
    s.textIndent = "0";
    s.textShadow = "none";
    s.letterSpacing = "normal";
    s.cursor = "pointer";
    s.userSelect = "none";
    s.opacity = "1";
    s.position = "static";
    s.transform = "none";
    s.transition = "none";
    s.animation = "none";
    s.filter = "none";
    s.pointerEvents = "auto";
  }

  function parseColor(value) {
    const match = /^rgba?\(([^)]+)\)$/i.exec(value || "");
    if (!match) return null;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.slice(0, 3).some(Number.isNaN)) return null;
    return {
      r: parts[0],
      g: parts[1],
      b: parts[2],
      a: parts.length > 3 && !Number.isNaN(parts[3]) ? parts[3] : 1,
    };
  }

  function luminance({ r, g, b }) {
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  function detectDarkTheme() {
    for (const el of [document.querySelector("shreddit-app"), document.body, document.documentElement]) {
      if (!el) continue;
      const bg = parseColor(getComputedStyle(el).backgroundColor);
      if (bg && bg.a > 0) return luminance(bg) < 0.45;
    }
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const fg = parseColor(getComputedStyle(el).color);
      if (fg && fg.a > 0) return luminance(fg) > 0.55;
    }
    return false;
  }

  function refreshTheme() {
    const next = detectDarkTheme();
    if (next === darkTheme) return;
    darkTheme = next;
    for (const record of records.values()) {
      if (record.badge) applyStatus(record);
    }
  }

  function isLiveRecord(record) {
    return records.get(record.id) === record && record.el.isConnected;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function enqueue(record, front) {
    if (!isLiveRecord(record)) return;

    if (record.inQueue) {
      if (front) {
        const index = queue.indexOf(record);
        if (index > 0) {
          queue.splice(index, 1);
          queue.unshift(record);
        }
      }
    } else {
      record.inQueue = true;
      if (front) queue.unshift(record);
      else queue.push(record);
    }
    drainQueue();
  }

  function recheck(record) {
    if (!isLiveRecord(record)) return;
    // Bump the token so an in-flight response for the old check is ignored.
    record.token += 1;
    record.forceFresh = true;
    record.skipThreadBatch = false;
    record.profileBatchTried = false;
    record.status = "pending";
    record.reason = "";
    applyStatus(record);
    enqueue(record, true);
  }

  function removeFromQueue(record) {
    const index = queue.indexOf(record);
    if (index !== -1) queue.splice(index, 1);
    record.inQueue = false;
  }

  function pruneQueue() {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const record = queue[index];
      if (isLiveRecord(record)) continue;
      queue.splice(index, 1);
      record.inQueue = false;
    }
  }

  function applyResult(record, result) {
    if (!isLiveRecord(record)) return;
    record.status = VALID_STATUSES.has(result?.status) ? result.status : "error";
    record.reason = typeof result?.reason === "string" ? result.reason : "";
    record.forceFresh = false;
    applyStatus(record);
  }

  // A 429 or an explicit network-security block pauses the whole queue. Other
  // errors (one bad thread, an age gate, a 500) stay scoped to that comment.
  function applyCooldown(result) {
    if (!result) return null;
    const now = Date.now();
    const explicit = Number.isFinite(result.retryAfterMs) && result.retryAfterMs > 0
      ? result.retryAfterMs
      : 0;

    if (result.status === "ratelimited") {
      cooldownUntil = Math.max(cooldownUntil, now + (explicit || RATE_LIMIT_COOLDOWN_MS));
      return "ratelimit";
    }
    if (result.status === "error" && /blocked|HTTP 403/i.test(result.reason || "")) {
      cooldownUntil = Math.max(cooldownUntil, now + (explicit || BLOCK_COOLDOWN_MS));
      return "block";
    }
    return null;
  }

  // Once Reddit starts refusing requests, stop the rest of the queue instead
  // of retrying every comment. The badges become clickable retries after the
  // cooldown; a click made while a request was in flight is kept.
  function stopQueueWith(kind) {
    const result = kind === "ratelimit"
      ? { status: "ratelimited", reason: "Reddit rate-limited the queue; wait and click to re-check" }
      : { status: "error", reason: "Reddit blocked the public page; wait and click to re-check" };

    const pending = queue.slice();
    queue.length = 0;
    const clicked = [];

    for (const record of pending) {
      record.inQueue = false;
      if (!isLiveRecord(record)) continue;
      if (record.forceFresh) {
        clicked.push(record);
        continue;
      }
      applyResult(record, result);
    }

    for (const record of clicked) enqueue(record, true);
  }

  function waitForSlot() {
    const waitMs = Math.max(lastCheckFinishedAt + CHECK_INTERVAL_MS, cooldownUntil) - Date.now();
    return waitMs > 0 ? delay(waitMs) : Promise.resolve();
  }

  function threadUrlOf(permalink) {
    if (!publicCheck || typeof publicCheck.threadUrlFromPermalink !== "function") return null;
    return publicCheck.threadUrlFromPermalink(permalink);
  }

  function getThreadCache(threadUrl) {
    const entry = threadCache.get(threadUrl);
    if (!entry) return null;
    if (Date.now() - entry.at > CACHE_TTL_MS) {
      threadCache.delete(threadUrl);
      return null;
    }
    return entry;
  }

  function getCachedResult(threadUrl, id) {
    const entry = getThreadCache(threadUrl);
    return entry ? entry.results.get(id) || null : null;
  }

  function setCachedResult(threadUrl, id, result) {
    if (!threadUrl || !result) return;
    if (result.status !== "visible" && result.status !== "removed") return;

    let entry = getThreadCache(threadUrl);
    if (!entry) {
      entry = { at: Date.now(), results: new Map() };
      threadCache.set(threadUrl, entry);
      if (threadCache.size > MAX_THREAD_CACHE_ENTRIES) {
        const oldest = threadCache.keys().next().value;
        if (oldest !== undefined) threadCache.delete(oldest);
      }
    }
    entry.results.set(id, result);
    // A fresh focused result overrides what a profile batch previously saw.
    for (const profileEntry of profileCache.values()) {
      if (result.status === "removed") profileEntry.visibleIds.delete(id);
      else profileEntry.visibleIds.add(id);
    }
  }

  function getProfileCache(profileUrl) {
    const entry = profileCache.get(profileUrl);
    if (!entry) return null;
    if (Date.now() - entry.at > CACHE_TTL_MS) {
      profileCache.delete(profileUrl);
      return null;
    }
    return entry;
  }

  function setProfileCache(profileUrl, usable, visibleIds) {
    profileCache.set(profileUrl, {
      at: Date.now(),
      usable: !!usable,
      visibleIds: new Set(visibleIds || []),
    });
    if (profileCache.size > MAX_PROFILE_CACHE_ENTRIES) {
      const oldest = profileCache.keys().next().value;
      if (oldest !== undefined) profileCache.delete(oldest);
    }
  }

  function profileCandidates() {
    return queue.filter(
      (record) =>
        isLiveRecord(record) &&
        record.profileEligible &&
        !record.forceFresh &&
        !record.profileBatchTried
    );
  }

  // One logged-out profile fetch can confirm every visible comment among the
  // first page. Missing ids stay queued for a focused permalink check, so
  // pagination or a truncated public profile can never become a false
  // "removed". Failures fall back to the focused checks too.
  async function applyProfileBatch() {
    if (profileCandidates().length === 0) return;

    const profileUrl = publicCheck && typeof publicCheck.publicProfileUrl === "function"
      ? publicCheck.publicProfileUrl(location.pathname, location.search)
      : null;
    if (!profileUrl) return;

    let entry = getProfileCache(profileUrl);
    if (!entry) {
      await waitForSlot();
      if (profileCandidates().length === 0) return;

      let result;
      try {
        result = await publicCheck.checkPublicProfile(profileUrl);
      } catch (error) {
        result = { ok: false, status: "error", reason: error?.message || String(error) };
      }
      lastCheckFinishedAt = Date.now();
      const kind = applyCooldown(result);
      if (kind) {
        stopQueueWith(kind);
        return;
      }

      if (result && result.ok && result.usable) {
        entry = { at: Date.now(), usable: true, visibleIds: new Set(result.visibleIds || []) };
      } else {
        // Remember the failed/unusable attempt briefly so every comment does
        // not retry the profile endpoint.
        entry = { at: Date.now(), usable: false, visibleIds: new Set() };
      }
      setProfileCache(profileUrl, entry.usable, entry.visibleIds);
    }

    for (const record of profileCandidates()) {
      record.profileBatchTried = true;
      if (!entry.usable || !entry.visibleIds.has(record.id)) continue;

      const result = { status: "visible", reason: "Found on the public profile" };
      removeFromQueue(record);
      applyResult(record, result);
      setCachedResult(threadUrlOf(record.permalink), record.id, result);
    }
  }

  function batchMembersFor(threadUrl) {
    return queue.filter(
      (record) =>
        isLiveRecord(record) &&
        !record.skipThreadBatch &&
        threadUrlOf(record.permalink) === threadUrl
    );
  }

  async function runSingleCheck(record) {
    // The record stays queued while this request runs so a click can move it
    // to the front and invalidate this result by bumping record.token.
    const ticket = record.token;
    await waitForSlot();
    if (!isLiveRecord(record) || record.token !== ticket) return;

    let result;
    try {
      result = await publicCheck.checkPublicComment(record.permalink, record.id);
    } catch (error) {
      result = { status: "error", reason: error?.message || String(error) };
    } finally {
      lastCheckFinishedAt = Date.now();
    }
    const kind = applyCooldown(result);

    if (!isLiveRecord(record) || record.token !== ticket) {
      if (kind) stopQueueWith(kind);
      return;
    }
    removeFromQueue(record);
    applyResult(record, result);
    setCachedResult(threadUrlOf(record.permalink), record.id, result);
    if (kind) stopQueueWith(kind);
  }

  async function runThreadBatch(threadUrl, firstRecord) {
    const ticket = firstRecord.token;
    await waitForSlot();
    if (!isLiveRecord(firstRecord)) return;

    const members = batchMembersFor(threadUrl);
    if (members.length < 2) {
      // Other members disappeared while waiting; use the focused permalink.
      if (isLiveRecord(firstRecord) && firstRecord.token === ticket) {
        await runSingleCheck(firstRecord);
      }
      return;
    }

    const tokens = new Map(members.map((record) => [record, record.token]));
    let result;
    try {
      result = await publicCheck.checkPublicThread(threadUrl, members.map((record) => record.id));
    } catch (error) {
      result = { ok: false, status: "error", reason: error?.message || String(error) };
    } finally {
      lastCheckFinishedAt = Date.now();
    }
    const kind = applyCooldown(result);

    if (result && result.ok) {
      for (const record of members) {
        const found = result.results ? result.results[record.id] : null;
        if (found) setCachedResult(threadUrl, record.id, found);

        const unchanged = record.token === tokens.get(record);
        if (!found || !isLiveRecord(record) || !unchanged) {
          // Clicked records stay eligible for a fresh batch; unresolved
          // records leave batch mode so the next pass uses their permalink.
          record.skipThreadBatch = !unchanged;
          continue;
        }

        removeFromQueue(record);
        applyResult(record, found);
        record.skipThreadBatch = true;
      }
      return;
    }

    if (kind) {
      stopQueueWith(kind);
      return;
    }

    for (const record of members) {
      record.skipThreadBatch = true;
    }
  }

  async function drainQueue() {
    if (busy) return;
    busy = true;

    try {
      while (true) {
        pruneQueue();
        if (queue.length === 0) break;

        // A click recheck is urgent and bypasses the profile batch.
        if (!queue[0].forceFresh) {
          try {
            await applyProfileBatch();
          } catch (error) {
            console.warn("[Reddit Shadowcheck] profile batch failed", error);
          }
        }

        pruneQueue();
        if (queue.length === 0) break;

        const record = queue[0];
        const threadUrl = threadUrlOf(record.permalink);

        if (threadUrl && !record.forceFresh) {
          const cached = getCachedResult(threadUrl, record.id);
          if (cached) {
            removeFromQueue(record);
            applyResult(record, cached);
            continue;
          }
        }

        if (threadUrl) {
          const members = batchMembersFor(threadUrl);
          if (members.length >= 2) {
            try {
              await runThreadBatch(threadUrl, record);
            } catch (error) {
              console.warn("[Reddit Shadowcheck] thread batch failed", error);
              for (const member of batchMembersFor(threadUrl)) member.skipThreadBatch = true;
            }
            continue;
          }
        }

        try {
          await runSingleCheck(record);
        } catch (error) {
          console.warn("[Reddit Shadowcheck] content check failed", error);
          // Do not leave a broken record at the head of the queue forever.
          if (isLiveRecord(record) && record.inQueue) {
            removeFromQueue(record);
            applyResult(record, { status: "error", reason: error?.message || "Check failed" });
          }
        }
      }
    } finally {
      busy = false;
    }
  }

  function scheduleScan(delayMs = SCAN_DELAY_MS) {
    if (scanPending) return;
    scanPending = true;
    window.setTimeout(() => {
      scanPending = false;
      scan();
    }, delayMs);
  }

  function start() {
    scan();

    if (!document.body) {
      document.addEventListener("DOMContentLoaded", start, { once: true });
      return;
    }

    const observer = new MutationObserver(() => scheduleScan());
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "username",
        "permalink",
        "author",
        "thingid",
        "comment-id",
        "data-fullname",
        "data-permalink",
        "data-author",
      ],
    });

    window.addEventListener("popstate", () => scheduleScan(0));
    window.addEventListener("hashchange", () => scheduleScan(0));
  }

  start();
})();
