import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getUnreadCount, listTopicDigests, renderTopicsPage } from "../src/worker/inbox";

const username = "topic-inbox";

async function reset(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM topic_digest_items WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM topic_digests WHERE username = ?").bind(username),
    env.DB.prepare("DELETE FROM notifications WHERE username = ?").bind(username)
  ]);
}

beforeEach(reset);
afterEach(reset);

describe("topic inbox", () => {
  it("lists digests, counts unread, and renders actions", async () => {
    const digest = await env.DB.prepare(
      `INSERT INTO topic_digests (username, window_start, story_count, created_at)
       VALUES (?, ?, 1, ?) RETURNING id`
    )
      .bind(username, 900, 1)
      .first<{ id: number }>();

    await env.DB.prepare(
      `INSERT INTO topic_digest_items
         (digest_id, username, story_id, topic_id, topic_label, score,
          story_title, story_url, story_author, rank)
       VALUES (?, ?, 42, 'ai', 'AI', 0.9, 'AI story', 'https://example.com', 'pg', 0)`
    )
      .bind(digest?.id, username)
      .run();

    const result = await listTopicDigests(env, username);
    expect(result.rows).toHaveLength(1);
    expect(result.items.get(digest?.id ?? 0)).toMatchObject([
      {
        digest_id: digest?.id,
        story_id: 42,
        topic_id: "ai",
        topic_label: "AI",
        story_title: "AI story",
        story_url: "https://example.com"
      }
    ]);

    expect(await getUnreadCount(env, username)).toBe(0);
    const unread = await getUnreadCount(
      { ...env, TOPIC_CLASSIFY_ENABLED: "1" } as typeof env,
      username
    );
    expect(unread).toBe(1);

    const html = renderTopicsPage({
      username,
      filter: "topics",
      before: null,
      rows: result.rows,
      items: result.items,
      hasMore: false,
      nextBefore: null,
      unread,
      csrfToken: "csrf",
      verified: true,
      topicsEnabled: true
    });

    expect(html).toContain("AI story");
    expect(html).toContain("https://example.com");
    expect(html).toContain('value="read"');
    expect(html).toContain('value="dismiss"');
    expect(html).toContain('value="delete"');
    expect(html).toContain('action="/notifications/topics"');
    expect(html).toContain('action="/notifications/topics/dismiss-all"');
    expect(html).toContain('href="/topic/ai"');
    expect(html).toContain('action="/notifications/topics/unsubscribe"');
    expect(html).toContain("Unsubscribe from AI");
    expect(html).toContain('href="/settings#topic-subscriptions"');
  });

  it("does not render unsafe story URLs", () => {
    const html = renderTopicsPage({
      username,
      filter: "topics",
      before: null,
      rows: [
        {
          id: 1,
          username,
          window_start: 0,
          story_count: 1,
          created_at: 1,
          read_at: null,
          dismissed_at: null
        }
      ],
      items: new Map([
        [
          1,
          [
            {
              digest_id: 1,
              story_id: 99,
              topic_id: "ai",
              topic_label: "AI",
              score: 0.9,
              story_title: "Bad link",
              story_url: "javascript:alert(1)",
              story_author: null,
              rank: 0
            }
          ]
        ]
      ]),
      hasMore: false,
      nextBefore: null,
      unread: 1,
      csrfToken: "csrf",
      verified: true
    });

    expect(html).not.toContain("javascript:");
    expect(html).toContain("/item?id=99");
  });

  it("excludes empty and deleted digests from unread and listing", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO topic_digests (username, window_start, story_count, created_at) VALUES (?, 0, 0, ?)"
      ).bind(username, now),
      env.DB.prepare(
        "INSERT INTO topic_digests (username, window_start, story_count, created_at, deleted_at) VALUES (?, 900, 1, ?, ?)"
      ).bind(username, now, now)
    ]);

    const unread = await getUnreadCount(env, username);
    const result = await listTopicDigests(env, username);

    expect(unread).toBe(0);
    expect(result.rows).toEqual([]);
  });
});
