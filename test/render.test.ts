import { describe, expect, it } from "vitest";
import { renderAboutPage, renderItemPage, renderListPage } from "../src/worker/render";

describe("renderListPage", () => {
  it("renders external links with noreferrer and rejects unsafe URLs", () => {
    const html = renderListPage({
      name: "topstories",
      page: 1,
      currentPath: "/",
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
      currentPath: "/item"
    });

    expect(html).toContain('id="reading-toggle"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain("Reading mode");
    expect(html).toContain('class="comment-toggle"');
    expect(html).toContain('aria-controls="comment-body-2"');
    expect(html).toContain('id="comment-body-2"');
    expect(html).toContain('data-share-path="/item?id=1"');
    expect(html).toContain('data-share-path="/item?id=2"');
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
    const html = renderAboutPage();

    expect(html).toContain("How linking works");
    expect(html).toContain("No password. No posting, voting, or submitting.");
    expect(html).toContain("Replies and voting stay on HN");
    expect(html).toContain("https://github.com/engineeringstuff/hackernewschat");
    expect(html).toContain('href="/privacy"');
  });
});
