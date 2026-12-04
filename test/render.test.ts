import { describe, expect, it } from "vitest";
import {
  renderAboutPage,
  renderItemPage,
  renderListPage,
  renderTopicPage,
  renderTopicsIndexPage
} from "../src/worker/render";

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
    expect(html).toContain("Your HN replies, without a password.");
    expect(html).toContain("data-dismiss-home-intro");
    expect(html).toContain("home-intro-benefits");
    expect(html).toContain("Replies and watched stories in one place.");
    expect(html).toContain("No password, ads, or third-party analytics");
    expect(html).toContain("Already linked? Open your inbox");
    expect(html).toContain('href="https://github.com/engineeringstuff/hackernewschat"');
    expect(html).toContain("Source on GitHub");
    expect(html).toContain('href="/notifications"');
    expect(html).not.toContain('href="/waitlist"');
    expect(html).toContain('href="/recover"');
    expect(html).toContain('aria-label="Site links"');
  });

  it("keeps the list heading accessible without rendering the old intro copy", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    expect(html).toContain('<h1 class="sr-only">Top stories</h1>');
    expect(html).not.toContain("Headlines open the original article");
    expect(html).toContain('src="/home-intro-init.js?v=');
  });

  it("renders Ask and Show lists with their own navigation and canonicals", () => {
    const ask = renderListPage({
      name: "askstories",
      page: 1,
      currentPath: "/ask",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });
    expect(ask).toContain('href="/ask"');
    expect(ask).toContain('href="/show"');
    expect(ask).toContain('<h1 class="sr-only">Ask HN</h1>');
    expect(ask).toContain('<link rel="canonical" href="https://hackandchat.com/ask"');

    const show = renderListPage({
      name: "showstories",
      page: 1,
      currentPath: "/show",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });
    expect(show).toContain('<h1 class="sr-only">Show HN</h1>');
    expect(show).toContain('<link rel="canonical" href="https://hackandchat.com/show"');
  });

  it("renders a dismissible iOS install hint", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    expect(html).toContain('id="ios-install"');
    expect(html).toContain("data-dismiss-ios-install");
    expect(html).toContain("Add to Home Screen");
  });

  it("renders a dismissible site notice", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: { generatedAt: 1, items: [] }
    });

    expect(html).toContain("data-dismiss-site-notice");
    expect(html).toContain('src="/site-notice-init.js?v=');
    expect(html).toContain('href="/about"');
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
            children: [
              {
                id: 3,
                parentId: 2,
                author: "carol",
                createdAt: 1,
                text: "<p>Reply</p>",
                deleted: false,
                children: []
              }
            ]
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
    expect(html).toContain("data-collapse-pending");
    expect(html).toContain('aria-controls="comment-body-2"');
    expect(html).toContain('id="comment-body-2"');
    expect(html).toContain('data-share-path="/item?id=1"');
    expect(html).toContain('data-share-path="/item?id=2#comment-2"');
    expect(html).toContain('data-comment-id="2"');
    expect(html).not.toContain('data-comment-id="3"');
    expect(html).not.toContain('aria-controls="comment-body-3"');
    expect(html).toContain("Share comment by");
    expect(html).toContain("3 comments");
    expect(html).toContain(">Vote<span");
    expect(html).toContain(">reply<span");
    expect(html).toContain(">vote<span");
    expect(html).toContain("https://news.ycombinator.com/vote?id=1&how=up&goto=item%3Fid%3D1");
    expect(html).toContain("https://news.ycombinator.com/vote?id=2&how=up&goto=item%3Fid%3D1#2");
    expect(html).toContain("Comments loaded (2)");
    expect(html).toContain("1 comment is not loaded here");
  });

  it("keeps root comments collapsible without adding controls to nested comments", () => {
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
            author: "root-leaf",
            createdAt: 1,
            text: "<p>Root leaf</p>",
            deleted: false,
            children: []
          },
          {
            id: 3,
            parentId: 1,
            author: "root",
            createdAt: 1,
            text: "<p>Root</p>",
            deleted: false,
            children: [
              {
                id: 4,
                parentId: 3,
                author: "nested-leaf",
                createdAt: 1,
                text: "<p>Nested leaf</p>",
                deleted: false,
                children: []
              }
            ]
          }
        ],
        total: 3,
        truncated: false
      },
      currentPath: "/item",
      siteOrigin: SITE_ORIGIN
    });

    expect(html).toContain('aria-controls="comment-body-2"');
    expect(html).toContain('aria-controls="comment-body-3"');
    expect(html).not.toContain('aria-controls="comment-body-4"');
  });
});

describe("renderAboutPage", () => {
  it("explains the no-password flow and links to the source", () => {
    const html = renderAboutPage(SITE_ORIGIN);

    expect(html).toContain("Hacker News, with notifications.");
    expect(html).toContain("How linking works");
    expect(html).toContain("No password. No posting, voting, or submitting.");
    expect(html).toContain("Replies and voting stay on HN");
    expect(html).toContain("Reply inbox");
    expect(html).toContain("Story watches");
    expect(html).toContain("https://github.com/engineeringstuff/hackernewschat");
    expect(html).toContain('href="/privacy"');
    expect(html).not.toContain("Topic follows");
  });

  it("lists topic follows only when topics are enabled", () => {
    expect(renderAboutPage(SITE_ORIGIN, true)).toContain("Topic follows");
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

    expect(html).toContain("<title>Hacker News replies by Web Push</title>");
    expect(html).toContain(
      '<meta property="og:title" content="Hacker News replies by Web Push" />'
    );
    expect(html).toContain("Live threads, reply notifications, story watches, and a private inbox");
    expect(html).toContain('<link rel="canonical" href="https://hackandchat.com/" />');
    expect(html).toContain('<meta property="og:url" content="https://hackandchat.com/" />');
    expect(html).toContain(
      '<meta property="og:image" content="https://hackandchat.com/og-image-v3.png" />'
    );
    expect(html).toContain('<meta property="og:image:width" content="1200" />');
    expect(html).toContain('<meta property="og:image:height" content="630" />');
    expect(html).toContain('<meta property="og:image:alt"');
    expect(html).toContain(
      '<meta name="twitter:image" content="https://hackandchat.com/og-image-v3.png" />'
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
    expect(html).toContain("2 comments");
  });

  it("renders clickable topic badges on item pages", () => {
    const html = renderItemPage({
      id: 1,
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
        id: 1,
        created_at_i: 1,
        type: "story",
        author: "pg",
        title: "Story",
        children: []
      },
      comments: { nodes: [], total: 0, truncated: false },
      currentPath: "/item",
      siteOrigin: SITE_ORIGIN,
      topicsEnabled: true,
      topicLabels: [{ id: "ai", label: "AI", score: 0.9 }]
    });

    expect(html).toContain('href="/topic/ai"');
    expect(html).toContain('title="Hack and Chat topic: AI (90% match)"');
    expect(html).toContain('href="/topics"');
  });

  it("renders topic badges for the provided labels", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
      siteOrigin: SITE_ORIGIN,
      snapshot: {
        generatedAt: 1,
        items: [{ id: 1, title: "AI story", score: 10, by: "pg", descendants: 0 }]
      },
      topicsEnabled: true,
      topicLabels: new Map([
        [
          1,
          [
            { id: "ai", label: "AI", score: 0.93 },
            { id: "security", label: "Security", score: 0.81 }
          ]
        ]
      ])
    });

    expect(html).toContain('aria-label="Topics"');
    expect(html).toContain('class="topic-badge"');
    expect(html).toContain('href="/topic/ai"');
    expect(html).toContain('title="Hack and Chat topic: AI (93% match)"');
    expect(html).toContain(">AI</a");
    expect(html).toContain(">Security</a");
    expect(html).toContain('href="/topics"');
  });

  it("renders the topic index and a filtered topic page", () => {
    const index = renderTopicsIndexPage({
      topics: [
        { id: "ai", label: "AI" },
        { id: "security", label: "Security" }
      ],
      counts: new Map([["ai", 2]]),
      siteOrigin: SITE_ORIGIN
    });
    expect(index).toContain('href="/topic/ai"');
    expect(index).toContain('href="/topic/security"');
    expect(index).toContain("2 page-1 stories");
    expect(index).toContain("How topics work");
    expect(index).toContain("public story titles");
    expect(index).toContain("beta-badge");

    const page = renderTopicPage({
      topic: { id: "ai", label: "AI" },
      items: [{ id: 7, title: "AI story", score: 10, by: "pg", descendants: 2 }],
      topicLabels: new Map([[7, [{ id: "ai", label: "AI", score: 0.9 }]]]),
      ranks: new Map([[7, 12]]),
      siteOrigin: SITE_ORIGIN
    });
    expect(page).toContain("AI story");
    expect(page).toContain('class="rank">12.</span>');
    expect(page).toContain('href="/topic/ai"');
    expect(page).toContain('href="/topics"');
    expect(page).toContain("Page-1 stories matched to AI by Hack and Chat.");
    expect(page).toContain("beta-badge");
    expect(page).toContain('id="topic-follow"');
    expect(page).toContain('data-topic-id="ai"');
    expect(page).toContain('aria-label="Follow AI topic"');
    expect(page).toMatch(/>\s*Follow\s*<\/button>/);
    expect(page).toMatch(/id="topic-follow"[\s\S]{0,300}hidden/);
    expect(page).toContain('id="topic-follow-dialog"');
    expect(page).toContain("Topic digest");
    expect(page).toContain("Link your username");
    expect(page).toContain('href="/claim"');
  });
});
