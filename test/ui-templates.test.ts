import { describe, expect, it } from "vitest";
import { renderClaimPage, renderInboxPage, renderPairPage } from "../src/worker/inbox";
import { renderListPage } from "../src/worker/render";

const SITE_ORIGIN = "https://hackandchat.com";

describe("UI template affordances", () => {
  it("styles claim verification actions as secondary buttons", () => {
    const html = renderClaimPage({ username: "alice", verified: false });

    expect(html).toContain('id="start-verify" class="text-button"');
  });

  it("hides the claim form once a username is linked", () => {
    const html = renderClaimPage({ username: "alice", verified: false });

    expect(html).toContain("Your linked username");
    expect(html).not.toContain('id="claim-form"');
    expect(html).toContain("JavaScript is required to link and verify a username.");
    expect(html).toContain('href="/settings#purge-account"');
  });

  it("explains both sides of the add-device flow", () => {
    const html = renderPairPage({ username: "alice" });

    expect(html).toContain("Create a code on this device");
    expect(html).toContain("Enter a code on the new device");
    expect(html).toContain("The Device ID is the second value shown with the code.");
    expect(html).toContain(
      '<p id="pair-code" class="pair-code" role="status" aria-live="polite"></p>'
    );
  });

  it("consolidates inbox reply actions around Hacker News", () => {
    const html = renderInboxPage({
      username: "alice",
      filter: "all",
      before: null,
      rows: [
        {
          id: 1,
          comment_id: 10,
          story_id: 2,
          parent_id: 3,
          author: "bob",
          story_title: "Story",
          snippet: "Reply",
          parent_excerpt: "Parent",
          created_at: 1,
          read_at: null,
          dismissed_at: null,
          kind: "reply"
        }
      ],
      hasMore: false,
      nextBefore: null,
      unread: 1,
      csrfToken: "csrf",
      verified: true
    });

    expect(html).toContain("Reply on HN");
    expect(html).toContain("View parent");
    expect(html).not.toContain("Open reply on HN");
    expect(html).not.toContain(">Reply</a>");
  });

  it("labels a watched-thread digest", () => {
    const html = renderInboxPage({
      username: "alice",
      filter: "all",
      before: null,
      rows: [
        {
          id: 1,
          comment_id: 10,
          story_id: 2,
          parent_id: 3,
          author: "bob",
          story_title: "Story",
          snippet: "2 new comments in this thread.",
          parent_excerpt: null,
          created_at: 1,
          read_at: null,
          dismissed_at: null,
          kind: "watch"
        }
      ],
      hasMore: false,
      nextBefore: null,
      unread: 1,
      csrfToken: "csrf",
      verified: true
    });

    expect(html).toContain("Watched thread");
    expect(html).toContain("latest from bob");
    expect(html).toContain("item?id=2#10");
  });

  it("keeps external story marks attached to the domain", () => {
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
          }
        ]
      }
    });

    expect(html).toContain(
      '(example.com)<span class="external-mark" aria-hidden="true">&nbsp;↗</span>'
    );
  });
});
