import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionDir = path.join(root, "reddit-shadowcheck");
const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, "manifest.json"), "utf8"));
const htmlCheck = require(path.join(extensionDir, "reddit-html.js"));

test("manifest is a minimal MV3 extension that loads the HTML checker first", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, "1.2");
  assert.deepEqual(manifest.permissions, []);
  assert.deepEqual(manifest.host_permissions, ["*://*.reddit.com/*"]);
  assert.equal(manifest.background, undefined);
  assert.deepEqual(manifest.content_scripts[0].js, ["reddit-html.js", "content.js"]);
  assert.equal(manifest.content_scripts[0].run_at, "document_idle");
  assert.deepEqual(manifest.content_scripts[0].matches, [
    "https://www.reddit.com/user/*",
    "https://old.reddit.com/user/*",
    "https://www.reddit.com/r/*/comments/*",
    "https://old.reddit.com/r/*/comments/*",
  ]);
});

test("publicPageUrl builds a canonical www.reddit.com thread URL", () => {
  assert.equal(
    htmlCheck.publicPageUrl(
      "/r/test/comments/post1/some_title/abc123/?utm_source=share#frag"
    ),
    "https://www.reddit.com/r/test/comments/post1/some_title/abc123/"
  );
  assert.equal(
    htmlCheck.publicPageUrl(
      "https://old.reddit.com/r/test/comments/post1/title/xyz789///?context=3"
    ),
    "https://www.reddit.com/r/test/comments/post1/title/xyz789/"
  );
  assert.equal(
    htmlCheck.publicPageUrl(
      "https://www.reddit.com/r/test/comments/post1/title/abc123.json"
    ),
    "https://www.reddit.com/r/test/comments/post1/title/abc123/"
  );
});

test("publicPageUrl rejects non-Reddit hosts and non-thread paths", () => {
  for (const permalink of [
    "https://evil.example/r/test/comments/post1/title/id1/",
    "https://reddit.com.evil.example/r/test/comments/post1/title/id1/",
    "javascript:alert(1)",
    "/r/test/",
    "/user/someone/",
    "",
    null,
  ]) {
    assert.equal(htmlCheck.publicPageUrl(permalink), null, `permalink: ${String(permalink)}`);
  }
});

test("threadUrlFromPermalink strips the slug and comment id", () => {
  assert.equal(
    htmlCheck.threadUrlFromPermalink(
      "https://www.reddit.com/r/test/comments/post1/some_title/abc123/?utm_source=share"
    ),
    "https://www.reddit.com/r/test/comments/post1/"
  );
  assert.equal(
    htmlCheck.threadUrlFromPermalink(
      "/r/test/comments/post1/title/comment/xyz789/"
    ),
    "https://www.reddit.com/r/test/comments/post1/"
  );
  assert.equal(htmlCheck.threadUrlFromPermalink("/user/alice/"), null);
});

test("publicProfileUrl canonicalizes profile paths and keeps sort controls", () => {
  assert.equal(
    htmlCheck.publicProfileUrl("/user/alice/comments/", "?sort=top&t=all&utm_source=share"),
    "https://www.reddit.com/user/alice/comments/?sort=top&t=all"
  );
  assert.equal(
    htmlCheck.publicProfileUrl("/u/alice", "?utm_source=share"),
    "https://www.reddit.com/user/alice/comments/"
  );
  assert.equal(htmlCheck.publicProfileUrl("/r/test/", ""), null);
});

test("recognizes every public removal placeholder", () => {
  for (const text of [
    "[removed]",
    "[deleted]",
    "[Removed by moderator]",
    "[ Removed by Reddit ]",
    "Removed by moderator",
    "Comment removed by moderator",
    "Removed by AutoModerator",
    "This comment was removed by a moderator.",
    "This comment has been deleted.",
    "Sorry, this comment has been removed.",
    "  [removed]  ",
  ]) {
    assert.equal(htmlCheck.isRemovedPlaceholder(text), true, `placeholder: ${text}`);
  }
});

test("does not treat ordinary comment text as a removal placeholder", () => {
  for (const text of [
    "hello there",
    "I removed the old wallpaper from my desktop",
    "The moderator removed my post, so I asked why",
    "This is [removed] text inside a normal sentence",
    "",
  ]) {
    assert.equal(htmlCheck.isRemovedPlaceholder(text), false, `text: ${text}`);
  }
});

test("bodyLooksRemoved accepts a placeholder with a little UI text beside it", () => {
  assert.equal(htmlCheck.bodyLooksRemoved("[removed] Reply"), true);
  assert.equal(htmlCheck.bodyLooksRemoved("Removed by moderator · 2h"), true);
  assert.equal(htmlCheck.bodyLooksRemoved("This comment was removed by Reddit."), true);
  assert.equal(
    htmlCheck.bodyLooksRemoved("A normal comment about how a moderator removed a post."),
    false
  );
});

test("checkPublicComment fetches the logged-out HTML page with credentials omitted", async () => {
  const calls = [];
  const result = await htmlCheck.checkPublicComment(
    "/r/test/comments/post1/title/abc123/?utm_source=share",
    "t1_abc123",
    {
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return { ok: true, status: 200, url, text: async () => "<html><body></body></html>" };
      },
    }
  );

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://www.reddit.com/r/test/comments/post1/title/abc123/"
  );
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.headers.Accept, "text/html,application/xhtml+xml");
  // Node has no DOMParser; the browser fixtures cover the parsed HTML paths.
  assert.deepEqual(result, { status: "error", reason: "HTML parser unavailable" });
});

test("HTTP 429 maps to ratelimited and carries a cooldown", async () => {
  const result = await htmlCheck.checkPublicComment(
    "/r/test/comments/post1/title/limited1/",
    "limited1",
    { fetchImpl: async () => ({ ok: false, status: 429, text: async () => "" }) }
  );
  assert.deepEqual(result, {
    status: "ratelimited",
    reason: "HTTP 429 from Reddit",
    retryAfterMs: 10000,
  });

  const withHeader = await htmlCheck.checkPublicComment(
    "/r/test/comments/post1/title/limited1/",
    "limited1",
    {
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        headers: { get: (name) => (name.toLowerCase() === "retry-after" ? "3" : null) },
        text: async () => "",
      }),
    }
  );
  assert.equal(withHeader.retryAfterMs, 3000);
});

test("HTTP 403 reports a Reddit block rather than a removal", async () => {
  const result = await htmlCheck.checkPublicComment(
    "/r/test/comments/post1/title/blocked1/",
    "blocked1",
    { fetchImpl: async () => ({ ok: false, status: 403, text: async () => "blocked" }) }
  );
  assert.equal(result.status, "error");
  assert.match(result.reason, /HTTP 403/);
  assert.equal(result.retryAfterMs, 30000);
});

test("thread and profile batch fetchers reject non-Reddit URLs before fetching", async () => {
  let fetched = 0;
  const fetchImpl = async () => {
    fetched += 1;
    return { ok: true, status: 200, text: async () => "" };
  };

  for (const url of ["https://evil.example/r/test/comments/post1/", "javascript:alert(1)", ""]) {
    const thread = await htmlCheck.checkPublicThread(url, ["id1"], { fetchImpl });
    assert.equal(thread.ok, false);
    assert.equal(thread.reason, "Invalid thread URL");

    const profile = await htmlCheck.checkPublicProfile(url, { fetchImpl });
    assert.equal(profile.ok, false);
    assert.equal(profile.reason, "Invalid profile URL");
  }
  assert.equal(fetched, 0);
});

test("thread batch fetch uses the shared thread URL and omits credentials", async () => {
  const calls = [];
  const result = await htmlCheck.checkPublicThread(
    "https://www.reddit.com/r/test/comments/post1/",
    ["vis1", "rem1"],
    {
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return { ok: true, status: 200, url, text: async () => "<html><body></body></html>" };
      },
    }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://www.reddit.com/r/test/comments/post1/");
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "HTML parser unavailable");
});

test("other HTTP, network, read and timeout failures map to error", async () => {
  const cases = [
    {
      fetchImpl: async () => ({ ok: false, status: 500, text: async () => "" }),
      reason: "HTTP 500",
    },
    {
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
      reason: "Network error: Failed to fetch",
    },
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        url: "https://www.reddit.com/r/test/comments/post1/title/id1/",
        text: async () => {
          throw new Error("stream broke");
        },
      }),
      reason: "Could not read the public page",
    },
  ];

  for (const { fetchImpl, reason } of cases) {
    const result = await htmlCheck.checkPublicComment(
      "/r/test/comments/post1/title/id1/",
      "id1",
      { fetchImpl }
    );
    assert.equal(result.status, "error");
    assert.equal(result.reason, reason);
  }

  const timedOut = await htmlCheck.checkPublicComment(
    "/r/test/comments/post1/title/id1/",
    "id1",
    {
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          });
        }),
    }
  );
  assert.deepEqual(timedOut, { status: "error", reason: "Request timed out" });
});

test("rejects invalid permalinks and missing IDs before fetching", async () => {
  let fetched = 0;
  const fetchImpl = async () => {
    fetched += 1;
    return { ok: true, status: 200, text: async () => "" };
  };

  for (const permalink of [
    "https://evil.example/r/test/comments/post1/title/id1/",
    "javascript:alert(1)",
    "/user/someone/",
    "",
    null,
  ]) {
    const result = await htmlCheck.checkPublicComment(permalink, "id1", { fetchImpl });
    assert.deepEqual(result, { status: "error", reason: "Invalid Reddit permalink" });
  }

  const missingId = await htmlCheck.checkPublicComment(
    "/r/test/comments/post1/title/id1/",
    "",
    { fetchImpl }
  );
  assert.deepEqual(missingId, { status: "error", reason: "Missing comment ID" });
  assert.equal(fetched, 0);
});

test("classifyPublicHtml validates its inputs", () => {
  assert.deepEqual(htmlCheck.classifyPublicHtml("<html></html>", ""), {
    status: "error",
    reason: "Missing comment ID",
  });
  assert.deepEqual(htmlCheck.classifyPublicHtml("", "abc"), {
    status: "error",
    reason: "Public page was empty",
  });
  assert.deepEqual(htmlCheck.classifyPublicHtml("<html></html>", "abc"), {
    status: "error",
    reason: "HTML parser unavailable",
  });
});
