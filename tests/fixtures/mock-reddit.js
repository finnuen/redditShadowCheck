// Test-only stand-in for Reddit's public pages. The content smoke fixtures
// load this before reddit-html.js so badges can be exercised without
// contacting Reddit or loading the real extension. Responses are keyed by the
// last path segment of the requested URL (post1 for a thread page, comments
// for a profile page, or the comment id for a focused permalink).
(() => {
  function visibleComment(id, text, nested = "") {
    return (
      `<shreddit-comment thingid="t1_${id}" author="alice" permalink="/r/test/comments/post1/title/${id}/">` +
      `<div slot="commentMeta"><span>alice</span></div>` +
      `<div slot="comment"><div id="t1_${id}-comment-rtjson-content"><p>${text}</p></div></div>` +
      `${nested}</shreddit-comment>`
    );
  }

  function removedComment(id, placeholder, nested = "") {
    return (
      `<shreddit-comment thingid="t1_${id}" author="alice" permalink="/r/test/comments/post1/title/${id}/">` +
      `<div slot="commentMeta"><span>alice</span></div>` +
      `<div slot="comment"><p>${placeholder}</p></div>` +
      `${nested}</shreddit-comment>`
    );
  }

  function threadPage(commentsHtml, { template = true, post = true } = {}) {
    const postHtml = post
      ? '<shreddit-post id="t3_post1" view-context="CommentsPage"></shreddit-post>'
      : "";
    const commentsBlock = template
      ? `<template><div id="comment-tree">${commentsHtml}</div></template>`
      : `<div id="comment-tree">${commentsHtml}</div>`;
    return (
      "<!doctype html><html><head><title>Reddit thread</title></head><body>" +
      `${postHtml}${commentsBlock}</body></html>`
    );
  }

  function profileComment(id, text) {
    return (
      `<shreddit-profile-comment comment-id="t1_${id}" href="/r/test/comments/post2/title/${id}/">` +
      `<div slot="comment"><div id="t1_${id}-post-rtjson-content"><p>${text}</p></div></div>` +
      "</shreddit-profile-comment>"
    );
  }

  function profilePage(commentsHtml) {
    return (
      "<!doctype html><html><head><title>Reddit profile</title></head><body>" +
      `<main><template><div id="profile-comments">${commentsHtml}</div></template></main>` +
      "</body></html>"
    );
  }

  const blockedPage =
    "<!doctype html><html><body><div>You've been blocked by network security.</div></body></html>";
  const loginPage =
    "<!doctype html><html><head><title>Log in to continue</title></head><body><h1>Log in to continue</h1></body></html>";

  // Shared thread page for post1: used by both the modern and old live
  // fixtures. It contains modern ids (vis1/rem1) and old-fixture ids
  // (ovis1/orem1); extra ids are ignored by classifyThreadHtml.
  const post1Page = threadPage(
    visibleComment("vis1", "Parent visible comment", removedComment("rem1", "Removed by moderator")) +
      visibleComment("ovis1", "Old visible comment", removedComment("orem1", "[deleted]")) +
      removedComment("rate1", "Rate limited body")
  );

  // Public profile page: prof1/prof3/oprof1 are visible; prof2/oprof2 are
  // absent and must fall back to their focused permalink checks.
  const commentsPage = profilePage(
    profileComment("prof1", "Profile visible") +
      profileComment("prof3", "Profile visible via template") +
      profileComment("oprof1", "Old profile visible")
  );

  const pages = {
    post1: { status: 200, html: post1Page },
    vis1: { status: 200, html: threadPage(visibleComment("vis1", "Parent visible comment")) },
    rem1: { status: 200, html: threadPage(removedComment("rem1", "Removed by moderator")) },
    fresh1: { status: 200, html: threadPage(visibleComment("fresh1", "Fresh comment")) },
    rate1: { status: 429, html: "Too Many Requests" },
    err1: { status: 500, html: "Server error" },

    comments: { status: 200, html: commentsPage },
    prof1: { status: 200, html: threadPage(visibleComment("prof1", "Profile visible")) },
    // No prof2 comment in the public page: focused check reports removed.
    prof2: { status: 200, html: threadPage(visibleComment("someoneelse", "Another comment")) },
    prof3: { status: 200, html: threadPage(visibleComment("prof3", "Profile visible")) },

    ovis1: { status: 200, html: threadPage(visibleComment("ovis1", "Old visible comment")) },
    orem1: { status: 200, html: threadPage(removedComment("orem1", "[deleted]")) },
    oerr1: { status: 500, html: "Server error" },
    oprof1: { status: 200, html: threadPage(visibleComment("oprof1", "Old profile visible")) },
    // No oprof2 comment in the public page: focused check reports removed.
    oprof2: { status: 200, html: threadPage(visibleComment("unrelated", "Other comment")) },

    block1: { status: 200, html: blockedPage },
    login1: { status: 200, html: loginPage },
    media1: {
      status: 200,
      html: threadPage(
        '<shreddit-comment thingid="t1_media1" author="alice" permalink="/r/test/comments/postMedia/title/media1/">' +
          '<div slot="commentMeta"><span>alice</span></div>' +
          '<div slot="comment"><shreddit-media></shreddit-media></div>' +
          "</shreddit-comment>"
      ),
    },
    empty1: {
      status: 200,
      html: threadPage(
        '<shreddit-comment thingid="t1_empty1" author="alice" permalink="/r/test/comments/postEmpty/title/empty1/"></shreddit-comment>'
      ),
    },
    after1: { status: 200, html: threadPage(visibleComment("after1", "Should not be fetched after a block")) },
  };

  window.__rscSent = [];
  window.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url), location.href);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const key = parts[parts.length - 1] || "";
    window.__rscSent.push({
      key,
      url: String(url),
      credentials: init.credentials,
      accept: init.headers && init.headers.Accept,
      at: Math.round(performance.now()),
    });

    const page = pages[key] || { status: 200, html: blockedPage };
    const headers = page.status === 429
      ? { get: (name) => (String(name).toLowerCase() === "retry-after" ? "1" : null) }
      : { get: () => null };
    return {
      ok: page.status >= 200 && page.status < 300,
      status: page.status,
      url: parsed.href,
      redirected: false,
      headers,
      text: async () => page.html,
    };
  };
})();
