// Test-only stand-in for Reddit's public thread pages. The content smoke
// fixtures load this before reddit-html.js so badges can be exercised without
// contacting Reddit or loading the real extension.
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
    const commentsHtmlBlock = template
      ? `<template><div id="comment-tree">${commentsHtml}</div></template>`
      : `<div id="comment-tree">${commentsHtml}</div>`;
    return (
      "<!doctype html><html><head><title>Reddit thread</title></head><body>" +
      `${postHtml}${commentsHtmlBlock}</body></html>`
    );
  }

  const blockedPage =
    "<!doctype html><html><body><div>You've been blocked by network security.</div></body></html>";
  const loginPage =
    "<!doctype html><html><body><h1>Log in to continue</h1></body></html>";

  const pages = {
    vis1: {
      status: 200,
      html: threadPage(
        visibleComment(
          "vis1",
          "Parent visible comment",
          removedComment("rem1", "Removed by moderator") +
            visibleComment("rate1", "Sibling child body")
        )
      ),
    },
    rem1: {
      status: 200,
      html: threadPage(removedComment("rem1", "Removed by moderator")),
    },
    rate1: { status: 429, html: "Too Many Requests" },
    err1: { status: 500, html: "Server error" },
    fresh1: {
      status: 200,
      html: threadPage(visibleComment("fresh1", "Fresh comment")),
    },
    prof1: {
      status: 200,
      html: threadPage(visibleComment("prof1", "Profile visible"), { template: false }),
    },
    // No prof2 comment in the public page: target absent on a valid thread.
    prof2: {
      status: 200,
      html: threadPage(visibleComment("someoneelse", "Another comment")),
    },
    prof3: {
      status: 200,
      html: threadPage(visibleComment("prof3", "Profile visible via template")),
    },
    ovis1: {
      status: 200,
      html: threadPage(
        visibleComment(
          "ovis1",
          "Old visible comment",
          removedComment("orem1", "[deleted]")
        )
      ),
    },
    orem1: { status: 200, html: threadPage(removedComment("orem1", "[deleted]")) },
    oerr1: { status: 500, html: "Server error" },
    oprof1: {
      status: 200,
      html: threadPage(visibleComment("oprof1", "Old profile visible"), { template: false }),
    },
    // No oprof2 comment in the public page.
    oprof2: {
      status: 200,
      html: threadPage(visibleComment("unrelated", "Other comment")),
    },
    block1: { status: 200, html: blockedPage },
    login1: { status: 200, html: loginPage },
    media1: {
      status: 200,
      html: threadPage(
        '<shreddit-comment thingid="t1_media1" author="alice" permalink="/r/test/comments/post1/title/media1/">' +
          '<div slot="commentMeta"><span>alice</span></div>' +
          '<div slot="comment"><shreddit-media></shreddit-media></div>' +
          "</shreddit-comment>"
      ),
    },
    empty1: {
      status: 200,
      html: threadPage(
        '<shreddit-comment thingid="t1_empty1" author="alice" permalink="/r/test/comments/post1/title/empty1/"></shreddit-comment>'
      ),
    },
  };

  window.__rscSent = [];
  window.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url), location.href);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const id = parts[parts.length - 1] || "";
    window.__rscSent.push({
      id,
      url: String(url),
      credentials: init.credentials,
      accept: init.headers && init.headers.Accept,
      at: Math.round(performance.now()),
    });

    const page = pages[id] || { status: 200, html: blockedPage };
    return {
      ok: page.status >= 200 && page.status < 300,
      status: page.status,
      url: parsed.href,
      redirected: false,
      text: async () => page.html,
    };
  };
})();
