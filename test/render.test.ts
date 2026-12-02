import { describe, expect, it } from "vitest";
import { renderAboutPage, renderItemPage, renderListPage } from "../src/worker/render";

const SITE_ORIGIN = "https://hackandchat.com";

describe("renderListPage", () => {
  it("renders external links with noreferrer and rejects unsafe URLs", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: {
        generatedAt: 1,
        items: [
          {
            id: 1,
            title: "Example",
            url: "https://example.com/story",
            score: 10,
            by: "pg",
            descendants: 2
          },
          {
            id: 2,
            title: "Unsafe",
            url: "javascript:alert(1)",
            score: 0,
            by: "x",
            descendants: 0
          }
        ]
      }
    });

    expect(html).toMatch(/href="https:\/\/example\.com\/story"\s+rel="noreferrer"/);
    expect(html).toContain('href="/item?id=2"');
    expect(html).toContain("https://news.ycombinator.com/vote?id=1&how=up&goto=item%3Fid%3D1");
    expect(html).toContain("vote on HN");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Example");
    expect(html).toContain('id="settings-link"');
    expect(html).toContain('href="/settings"');
    expect(html).toContain('<ol class="story-list"');
  });

  it("escapes story titles", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: {
        generatedAt: 1,
        items: [
          {
            id: 1,
            title: "<script>alert(1)</script>"
          }
        ]
      }
    });

    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("explains the inbox on the home page", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    expect(html).toContain('class="home-intro"');
    expect(html).toContain('href="https://github.com/engineeringstuff/hackernewschat"');
    expect(html).toContain("Source on GitHub");
    expect(html).toContain('href="/notifications"');
    expect(html).not.toContain('href="/waitlist"');
    expect(html).toContain('href="/recover"');
    expect(html).toContain('aria-label="Site links"');
  });

  it("renders the login action by default in the header", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    expect(html).toContain('id="auth-action"');
    expect(html).toContain('href="/claim"');
    expect(html).toContain("Log in");
  });

  it("shows the product tagline in the site notice", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    expect(html).toContain("Unofficial Hacker News companion — get notified on comment replies,");
    expect(html).toContain('<a href="/about">and more</a>');
    expect(html).toContain('href="https://ma.tthewjohnson.com"');
    expect(html).toContain("Made by Ma.tthewJohnson.com");
    expect(html).toContain('src="/headshot1.png"');
  });

  it("labels the loaded comment count when HN has more comments", () => {
    const html = renderItemPage({
      id: 1,
      storyId: 1,
      story: {
        id: 1,
        title: "Story",
        by: "pg",
        time: 1,
        score: 1,
        descendants: 3
      },
      tree: {
        id: 1,
        created_at_i: 1,
        type: "story",
        author: "pg",
        title: "Story",
        children: []
      },
      comments: {
        nodes: [
          {
            id: 2,
            parentId: 1,
            author: "bob",
            createdAt: 1,
            text: "<p>Hello</p>",
            deleted: false,
            children: []
          }
        ],
        total: 2,
        truncated: false
      },
      currentPath: "/item",
      siteOrigin: SITE_ORIGIN
    });

    expect(html).toContain('id="reading-toggle"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Reading mode");
    expect(html).toContain('class="comment-toggle"');
    expect(html).toContain('aria-controls="comment-body-2"');
    expect(html).toContain('id="comment-body-2"');
    expect(html).toContain('data-share-path="/item?id=1"');
    expect(html).toContain('data-share-path="/item?id=2#comment-2"');
    expect(html).toContain('data-comment-id="2"');
    expect(html).toContain("Share comment by");
    expect(html).toContain("3 comments on HN");
    expect(html).toContain("Vote on HN");
    expect(html).toContain("vote on HN");
    expect(html).toContain("https://news.ycombinator.com/vote?id=1&how=up&goto=item%3Fid%3D1");
    expect(html).toContain("https://news.ycombinator.com/vote?id=2&how=up&goto=item%3Fid%3D1#2");
    expect(html).toContain("Comments loaded (2)");
    expect(html).toContain("1 comment is not loaded here");
  });
});

describe("renderAboutPage", () => {
  it("explains the no-password flow and links to the source", () => {
    const html = renderAboutPage(SITE_ORIGIN);

    expect(html).toContain("How linking works");
    expect(html).toContain("No password. No posting, voting, or submitting.");
    expect(html).toContain("Replies and voting stay on HN");
    expect(html).toContain("https://github.com/engineeringstuff/hackernewschat");
    expect(html).toContain('href="/privacy"');
  });
});

describe("social metadata", () => {
  it("emits absolute canonical and image tags for lists", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    expect(html).toContain("<title>Hack and Chat — Hacker News replies, without the login</title>");
    expect(html).toContain(
      '<meta property="og:title" content="Hack and Chat — Hacker News replies, without the login" />'
    );
    expect(html).toContain("Live threads, reply notifications, story watches, and optional push");
    expect(html).toContain('<link rel="canonical" href="https://hackandchat.com/" />');
    expect(html).toContain('<meta property="og:url" content="https://hackandchat.com/" />');
    expect(html).toContain(
      '<meta property="og:image" content="https://hackandchat.com/og-image-v2.png" />'
    );
    expect(html).toContain('<meta property="og:image:width" content="1200" />');
    expect(html).toContain('<meta property="og:image:height" content="630" />');
    expect(html).toContain('<meta property="og:image:alt"');
    expect(html).toContain(
      '<meta name="twitter:image" content="https://hackandchat.com/og-image-v2.png" />'
    );
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).toContain('<meta property="og:locale" content="en_US" />');
    expect(html).toContain('<meta property="og:type" content="website" />');
  });

  it("canonicalizes comment permalinks to the story and marks items as articles", () => {
    const html = renderItemPage({
      id: 2,
      storyId: 1,
      story: {
        id: 1,
        title: "Story",
        by: "pg",
        time: 1,
        score: 1,
        descendants: 0
      },
      tree: {
        id: 2,
        created_at_i: 1,
        type: "comment",
        author: "bob",
        story_id: 1,
        parent_id: 1,
        children: []
      },
      comments: { nodes: [], total: 0, truncated: false },
      currentPath: "/item",
      siteOrigin: SITE_ORIGIN
    });

    expect(html).toContain("<title>Story | Hack and Chat</title>");
    expect(html).toContain('<meta property="og:title" content="Story" />');
    expect(html).toContain("Story — 1 point, 0 comments, by pg on Hacker News.");
    expect(html).toContain('<link rel="canonical" href="https://hackandchat.com/item?id=1" />');
    expect(html).toContain(
      '<meta property="og:url" content="https://hackandchat.com/item?id=1" />'
    );
    expect(html).toContain('<meta property="og:type" content="article" />');
    expect(html).not.toContain('canonical" href="https://hackandchat.com/item?id=2"');
  });

  it("canonicalizes the news tab to the home page", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/news",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    expect(html).toContain('<link rel="canonical" href="https://hackandchat.com/" />');
  });

  it("falls back to the loaded comment count when story metadata is missing", () => {
    const html = renderItemPage({
      id: 1,
      storyId: 1,
      story: null,
      tree: {
        id: 1,
        created_at_i: 1,
        type: "story",
        author: "pg",
        title: "Story",
        children: []
      },
      comments: { nodes: [], total: 2, truncated: false },
      currentPath: "/item",
      siteOrigin: SITE_ORIGIN
    });

    expect(html).toContain("Story — 0 points, 2 comments, by pg on Hacker News.");
    expect(html).toContain("2 comments on HN");
  });
});
