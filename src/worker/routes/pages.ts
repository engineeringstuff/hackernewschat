import { Hono } from "hono";
import type { Context } from "hono";
import { HN_ORIGIN, RATE_LIMITS, TOPIC, TTL } from "../../shared/config";
import { etagFor, etagMatches } from "../../shared/crypto";
import type { AppEnv, Env } from "../../shared/env";
import { fetchItem, fetchTree, TreeTooLargeError } from "../../shared/hn";
import { parsePositiveInt } from "../../shared/ids";
import { MAX_PAGE, PAGE_SIZE } from "../../shared/lists";
import type { ListName, ListSnapshot } from "../../shared/lists";
import { errorMessage, log } from "../../shared/log";
import { RENDER_VERSION, SANITIZER_VERSION } from "../../shared/version";
import { clearSessionCookies, constantTimeEqual, csrfCookieName, getSession } from "../identity";
import {
  getUnreadCount,
  listNotifications,
  listTopicDigests,
  renderClaimPage,
  renderInboxPage,
  renderInboxSignedOut,
  renderPairPage,
  renderRecoverPage,
  renderTopicsPage
} from "../inbox";
import type { InboxFilter } from "../inbox";
import { parsePreferences } from "../../shared/prefs";
import { renderSettingsPage } from "../settings";
import { cacheKey, cachedJson, cachedResponse } from "../cache";
import { buildCommentTree, commentsEtag, lastCommentCreatedAt, lastCommentId } from "../comments";
import { getCookie } from "hono/cookie";
import { csrfGuard, noindex, privateNoStore } from "../middleware";
import { rateLimit } from "../rate-limit";
import {
  renderErrorPage,
  renderItemPage,
  renderItemUnavailablePage,
  renderAboutPage,
  renderListPage,
  renderNotFoundPage,
  renderNotImplementedPage,
  renderTopicPage,
  renderTopicsIndexPage
} from "../render";
import { loadTopicStats, renderTopicStatsPage } from "../topics/stats";
import { pushConfigured, vapidKeyPairValid } from "../../shared/push";
import { recordPushClick } from "../push";
import { renderDmcaPage, renderPrivacyPage, renderSecurityPage, renderTermsPage } from "../legal";
import { renderLlmsTxt, renderRobots, renderSitemap } from "../../shared/seo";
import { INDEXNOW_KEY, INDEXNOW_KEY_PATH } from "../../shared/site";
import {
  TOPICS,
  TOPIC_CONFIG_REVISION,
  loadTopicConfig,
  topicConfigRevision,
  type TopicBadge
} from "../../shared/topics";
import { badgesForScores, type TopicScoreRow } from "../topics/badges";

export const pages = new Hono<AppEnv>();

function siteOrigin(c: Context<AppEnv>): string {
  if (c.env.ENVIRONMENT === "development") {
    return new URL(c.req.url).origin;
  }

  return c.env.SITE_ORIGIN;
}

function parsePage(value: string | undefined): number | null {
  if (value === undefined) {
    return 1;
  }

  return parsePositiveInt(value);
}

function listVariant(path: string, name: ListName): string {
  if (name === "newest") {
    return "newest";
  }
  if (name === "askstories") {
    return "ask";
  }
  if (name === "showstories") {
    return "show";
  }

  return path === "/" ? "home" : "news";
}

async function loadSnapshot(env: Env, name: ListName): Promise<ListSnapshot | null> {
  const object = await env.LISTS.get(`lists/${name}.json`);
  if (!object) {
    return null;
  }

  try {
    return await object.json<ListSnapshot>();
  } catch {
    return null;
  }
}

function readConfigRevision(env: Env): string {
  try {
    return topicConfigRevision(env);
  } catch {
    return TOPIC_CONFIG_REVISION;
  }
}

async function readStoryTopicVersion(env: Env, storyId: number): Promise<string> {
  if (env.TOPIC_CLASSIFY_ENABLED !== "1") {
    return "0";
  }

  const configRevision = readConfigRevision(env);
  const version = await cachedJson<string | null>(
    cacheKey(env.ENVIRONMENT, "topic-version", storyId, configRevision),
    60,
    async () => {
      try {
        const row = await env.DB.prepare(
          `SELECT COUNT(*) AS n, COALESCE(MAX(classified_at), 0) AS at
             FROM story_topic_scores
            WHERE story_id = ?`
        )
          .bind(storyId)
          .first<{ n: number; at: number }>();
        return `${configRevision}:${row?.at ?? 0}:${row?.n ?? 0}`;
      } catch (error) {
        log("warn", "topic_story_revision_read_failed", { storyId, error: errorMessage(error) });
        return `${configRevision}:0:0`;
      }
    }
  );
  return version ?? `${configRevision}:0:0`;
}

async function loadTopicLabels(
  env: Env,
  name: ListName,
  page: number,
  snapshot: ListSnapshot
): Promise<Map<number, TopicBadge[]>> {
  if (env.TOPIC_CLASSIFY_ENABLED !== "1" || name !== "topstories" || page !== 1) {
    return new Map();
  }

  let config;
  try {
    config = loadTopicConfig(env);
  } catch (error) {
    log("warn", "topic_badges_config_failed", { error: errorMessage(error) });
    return new Map();
  }

  const ids = snapshot.items.slice(0, PAGE_SIZE).map((item) => item.id);
  if (ids.length === 0) {
    return new Map();
  }

  try {
    const rows = await env.DB.prepare(
      `SELECT story_id, topic_id, score, topic_revision, model
         FROM story_topic_scores
        WHERE story_id IN (SELECT json_extract(value, '$') FROM json_each(?))`
    )
      .bind(JSON.stringify(ids))
      .all<TopicScoreRow>();

    return badgesForScores(rows.results ?? [], TOPICS, config);
  } catch (error) {
    log("warn", "topic_labels_read_failed", { error: errorMessage(error) });
    return new Map();
  }
}

async function loadItemTopicLabels(env: Env, storyId: number): Promise<TopicBadge[]> {
  if (env.TOPIC_CLASSIFY_ENABLED !== "1") {
    return [];
  }

  try {
    const config = loadTopicConfig(env);
    const rows = await env.DB.prepare(
      `SELECT story_id, topic_id, score, topic_revision, model
         FROM story_topic_scores
        WHERE story_id = ?`
    )
      .bind(storyId)
      .all<TopicScoreRow>();

    return badgesForScores(rows.results ?? [], TOPICS, config).get(storyId) ?? [];
  } catch (error) {
    log("warn", "topic_item_labels_failed", { storyId, error: errorMessage(error) });
    return [];
  }
}

async function handleList(c: Context<AppEnv>, name: ListName): Promise<Response> {
  const page = parsePage(c.req.query("p"));
  if (page === null) {
    return c.text("Invalid page", 400);
  }

  if (page > MAX_PAGE) {
    return c.html(renderNotFoundPage(c.req.path), 404);
  }

  const variant = listVariant(c.req.path, name);
  const origin = siteOrigin(c);
  const topicsEnabled = c.env.TOPIC_CLASSIFY_ENABLED === "1";
  const topicVersion = name === "topstories" && page === 1 ? readConfigRevision(c.env) : "0";
  const key = cacheKey(
    c.env.ENVIRONMENT,
    "html",
    origin,
    `list:${name}:${variant}`,
    page,
    topicVersion
  );

  return cachedResponse(
    key,
    TTL.listHtml,
    async () => {
      const snapshot = await cachedJson<ListSnapshot | null>(
        cacheKey(c.env.ENVIRONMENT, "snapshot", name),
        TTL.listHtml,
        () => loadSnapshot(c.env, name)
      );

      if (!snapshot) {
        c.header("Cache-Control", "no-store");
        return c.html(
          renderListPage({
            name,
            page,
            snapshot,
            currentPath: c.req.path,
            siteOrigin: origin,
            topicsEnabled
          })
        );
      }

      const totalPages = Math.max(1, Math.ceil(snapshot.items.length / PAGE_SIZE));
      if (page > totalPages) {
        return c.html(renderNotFoundPage(c.req.path), 404);
      }

      const topicLabels = await loadTopicLabels(c.env, name, page, snapshot);
      const labelsVersion = JSON.stringify(
        [...topicLabels.entries()]
          .sort(([left], [right]) => left - right)
          .map(([storyId, badges]) => [storyId, badges.map((badge) => [badge.id, badge.score])])
      );
      const etag = await etagFor(
        `${RENDER_VERSION}:${SANITIZER_VERSION}:list:${origin}:${variant}:${page}:${topicVersion}:${JSON.stringify(snapshot.items)}:${labelsVersion}`
      );
      c.header("ETag", etag);

      if (etagMatches(c.req.raw, etag)) {
        c.header("Cache-Control", `public, max-age=${TTL.listHtml}`);
        return c.body(null, 304);
      }

      return c.html(
        renderListPage({
          name,
          page,
          snapshot,
          currentPath: c.req.path,
          siteOrigin: origin,
          topicsEnabled,
          topicLabels
        })
      );
    },
    c.req.raw
  );
}

pages.get("/", (c) => handleList(c, "topstories"));
pages.get("/about", (c) =>
  c.html(renderAboutPage(siteOrigin(c), c.env.TOPIC_CLASSIFY_ENABLED === "1"))
);

pages.get("/topics", noindex, async (c) => {
  if (c.env.TOPIC_CLASSIFY_ENABLED !== "1") {
    return c.html(renderNotFoundPage(c.req.path), 404);
  }

  const origin = siteOrigin(c);
  const topicVersion = readConfigRevision(c.env);

  return cachedResponse(
    cacheKey(c.env.ENVIRONMENT, "html", origin, "topics-index", 1, topicVersion),
    TTL.listHtml,
    async () => {
      const snapshot = await cachedJson<ListSnapshot | null>(
        cacheKey(c.env.ENVIRONMENT, "snapshot", "topstories"),
        TTL.listHtml,
        () => loadSnapshot(c.env, "topstories")
      );
      const topicLabels = snapshot
        ? await loadTopicLabels(c.env, "topstories", 1, snapshot)
        : new Map<number, TopicBadge[]>();
      const counts = new Map<string, number>();
      for (const badges of topicLabels.values()) {
        for (const badge of badges) {
          counts.set(badge.id, (counts.get(badge.id) ?? 0) + 1);
        }
      }
      const countsVersion = JSON.stringify(
        [...counts.entries()].sort(([left], [right]) => left.localeCompare(right))
      );
      const etag = await etagFor(
        `${RENDER_VERSION}:${SANITIZER_VERSION}:topics:${origin}:${topicVersion}:${countsVersion}`
      );

      c.header("ETag", etag);
      if (etagMatches(c.req.raw, etag)) {
        c.header("Cache-Control", `public, max-age=${TTL.listHtml}`);
        return c.body(null, 304);
      }

      return c.html(
        renderTopicsIndexPage({
          topics: TOPICS.map((topic) => ({ id: topic.id, label: topic.label })),
          counts,
          siteOrigin: origin,
          currentPath: c.req.path
        })
      );
    },
    c.req.raw
  );
});

pages.get("/topic/:id", noindex, async (c) => {
  if (c.env.TOPIC_CLASSIFY_ENABLED !== "1") {
    return c.html(renderNotFoundPage(c.req.path), 404);
  }

  const topic = TOPICS.find((entry) => entry.id === c.req.param("id"));
  if (!topic) {
    return c.html(renderNotFoundPage(c.req.path), 404);
  }

  const origin = siteOrigin(c);
  const topicVersion = readConfigRevision(c.env);

  return cachedResponse(
    cacheKey(c.env.ENVIRONMENT, "html", origin, `topic:${topic.id}`, 1, topicVersion),
    TTL.listHtml,
    async () => {
      const snapshot = await cachedJson<ListSnapshot | null>(
        cacheKey(c.env.ENVIRONMENT, "snapshot", "topstories"),
        TTL.listHtml,
        () => loadSnapshot(c.env, "topstories")
      );
      const topicLabels = snapshot
        ? await loadTopicLabels(c.env, "topstories", 1, snapshot)
        : new Map<number, TopicBadge[]>();
      const pageItems = snapshot ? snapshot.items.slice(0, PAGE_SIZE) : [];
      const ranks = new Map(pageItems.map((item, index) => [item.id, index + 1] as const));
      const items = pageItems.filter((item) =>
        topicLabels.get(item.id)?.some((badge) => badge.id === topic.id)
      );
      const renderedVersion = JSON.stringify(
        items.map((item) => ({
          id: item.id,
          title: item.title,
          url: item.url ?? null,
          by: item.by ?? null,
          score: item.score ?? null,
          descendants: item.descendants ?? null,
          rank: ranks.get(item.id) ?? null,
          badges: topicLabels.get(item.id)?.map((badge) => [badge.id, badge.score]) ?? []
        }))
      );
      const etag = await etagFor(
        `${RENDER_VERSION}:${SANITIZER_VERSION}:topic:${origin}:${topic.id}:${topicVersion}:${renderedVersion}`
      );

      c.header("ETag", etag);
      if (etagMatches(c.req.raw, etag)) {
        c.header("Cache-Control", `public, max-age=${TTL.listHtml}`);
        return c.body(null, 304);
      }

      return c.html(
        renderTopicPage({
          topic,
          items,
          topicLabels,
          ranks,
          siteOrigin: origin,
          currentPath: c.req.path
        })
      );
    },
    c.req.raw
  );
});

pages.get("/topics/stats", noindex, privateNoStore, async (c) => {
  if (c.env.TOPIC_CLASSIFY_ENABLED !== "1") {
    return c.html(renderNotFoundPage(c.req.path), 404);
  }

  const session = await getSession(c);
  if (!session || session.verifiedAt === null) {
    return c.redirect("/claim", 303);
  }

  const stats = await loadTopicStats(c.env);
  return c.html(
    renderTopicStatsPage({
      stats,
      siteOrigin: siteOrigin(c),
      currentPath: c.req.path
    })
  );
});

pages.get("/robots.txt", (c) =>
  cachedResponse(cacheKey(c.env.ENVIRONMENT, "seo", siteOrigin(c), "robots"), TTL.seo, async () =>
    c.body(renderRobots(siteOrigin(c)), 200, {
      "Content-Type": "text/plain; charset=utf-8"
    })
  )
);

pages.get("/sitemap.xml", (c) =>
  cachedResponse(cacheKey(c.env.ENVIRONMENT, "seo", siteOrigin(c), "sitemap"), TTL.seo, async () =>
    c.body(renderSitemap(siteOrigin(c)), 200, {
      "Content-Type": "application/xml; charset=utf-8"
    })
  )
);

pages.get(INDEXNOW_KEY_PATH, (c) =>
  c.body(INDEXNOW_KEY, 200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=86400"
  })
);

pages.get("/llms.txt", (c) =>
  cachedResponse(cacheKey(c.env.ENVIRONMENT, "seo", siteOrigin(c), "llms"), TTL.seo, async () =>
    c.body(renderLlmsTxt(siteOrigin(c)), 200, {
      "Content-Type": "text/plain; charset=utf-8"
    })
  )
);

pages.get("/news", (c) => handleList(c, "topstories"));
pages.get("/newest", (c) => handleList(c, "newest"));
pages.get("/ask", (c) => handleList(c, "askstories"));
pages.get("/show", (c) => handleList(c, "showstories"));

pages.get(
  "/item",
  noindex,
  rateLimit("item", RATE_LIMITS.item.limit, RATE_LIMITS.item.windowMs),
  async (c) => {
    const id = parsePositiveInt(c.req.query("id"));
    if (id === null) {
      return c.html(renderNotFoundPage(c.req.path), 404);
    }

    await recordPushClick(c);
    const origin = siteOrigin(c);
    const topicsEnabled = c.env.TOPIC_CLASSIFY_ENABLED === "1";
    const topicVersion = await readStoryTopicVersion(c.env, id);

    return cachedResponse(
      cacheKey(c.env.ENVIRONMENT, "html", origin, "item", id, topicVersion),
      TTL.itemHtml,
      async () => {
        let tree;

        try {
          tree = await cachedJson(cacheKey(c.env.ENVIRONMENT, "tree", id), TTL.tree, () =>
            fetchTree(c.env, id)
          );
        } catch (error) {
          if (error instanceof TreeTooLargeError) {
            c.header("Cache-Control", "no-store");
            return c.html(renderItemUnavailablePage(id));
          }
          throw error;
        }

        if (!tree) {
          return c.html(renderNotFoundPage(c.req.path), 404);
        }

        const storyId = tree.type === "story" ? tree.id : (tree.story_id ?? null);
        const headerId = storyId ?? id;
        const story = storyId
          ? await cachedJson(
              cacheKey(c.env.ENVIRONMENT, "item-story", storyId),
              TTL.meta,
              async () => {
                try {
                  return await fetchItem(c.env, storyId);
                } catch {
                  return null;
                }
              }
            )
          : null;
        const storyMeta = story
          ? {
              title: story.title ?? null,
              by: story.by ?? null,
              score: story.score ?? null,
              descendants: story.descendants ?? null,
              time: story.time ?? null,
              url: story.url ?? null,
              type: story.type ?? null
            }
          : null;
        const topicLabels = await loadItemTopicLabels(c.env, headerId);
        const labelsVersion = JSON.stringify(topicLabels.map((badge) => [badge.id, badge.score]));
        const etag = await etagFor(
          `${RENDER_VERSION}:${SANITIZER_VERSION}:item:${origin}:${c.req.path}:${id}:${topicVersion}:${labelsVersion}:${JSON.stringify(tree)}:${JSON.stringify(storyMeta)}`
        );

        c.header("ETag", etag);

        if (etagMatches(c.req.raw, etag)) {
          c.header("Cache-Control", `public, max-age=${TTL.itemHtml}`);
          return c.body(null, 304);
        }

        const comments = buildCommentTree(tree);
        const treeIsStory = tree.type === "story";
        const liveEtag = treeIsStory ? await commentsEtag(id, comments) : null;

        return c.html(
          renderItemPage({
            id,
            story,
            tree,
            storyId: headerId,
            comments,
            liveEtag,
            lastCommentId: lastCommentId(comments),
            lastCommentCreatedAt: lastCommentCreatedAt(comments),
            currentPath: c.req.path,
            siteOrigin: origin,
            topicsEnabled,
            topicLabels
          })
        );
      },
      c.req.raw
    );
  }
);

pages.get("/reply", (c) => {
  const id = parsePositiveInt(c.req.query("id"));
  if (id === null) {
    return c.text("Invalid id", 400);
  }

  return c.redirect(`${HN_ORIGIN}/reply?id=${id}`, 302);
});

pages.get("/privacy", (c) => c.html(renderPrivacyPage(siteOrigin(c), c.req.path)));
pages.get("/terms", (c) => c.html(renderTermsPage(siteOrigin(c), c.req.path)));
pages.get("/security", (c) => c.html(renderSecurityPage(siteOrigin(c), c.req.path)));
pages.get("/dmca", (c) => c.html(renderDmcaPage(siteOrigin(c), c.req.path)));

pages.get("/waitlist", (c) =>
  c.html(
    renderNotImplementedPage(
      "Waitlist closed",
      "The waitlist has closed. The reply inbox is available now.",
      "/waitlist"
    ),
    410
  )
);

pages.post("/waitlist", (c) => c.text("This waitlist has closed.", 410));
pages.post("/waitlist/delete", (c) => c.text("This waitlist has closed.", 410));

pages.post("/claim", privateNoStore, (c) =>
  c.html(
    renderNotImplementedPage(
      "JavaScript required",
      "Enable JavaScript to link and verify a username.",
      "/claim"
    ),
    400
  )
);

pages.get("/claim", privateNoStore, async (c) => {
  const session = await getSession(c);
  return c.html(
    renderClaimPage({
      username: session?.username,
      verified: session ? session.verifiedAt !== null : false,
      turnstileSiteKey: c.env.TURNSTILE_SITE_KEY
    })
  );
});

pages.post("/recover", privateNoStore, (c) =>
  c.html(
    renderNotImplementedPage(
      "JavaScript required",
      "Enable JavaScript to recover a claim.",
      "/recover"
    ),
    400
  )
);

pages.get("/recover", privateNoStore, (c) =>
  c.html(renderRecoverPage({ turnstileSiteKey: c.env.TURNSTILE_SITE_KEY }))
);

pages.post("/pair", privateNoStore, (c) =>
  c.html(
    renderNotImplementedPage("JavaScript required", "Enable JavaScript to add a device.", "/pair"),
    400
  )
);

pages.get("/pair", privateNoStore, async (c) => {
  const session = await getSession(c);
  return c.html(
    renderPairPage({
      username: session?.username,
      turnstileSiteKey: c.env.TURNSTILE_SITE_KEY
    })
  );
});

pages.get("/settings", noindex, privateNoStore, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.redirect("/claim", 303);
  }

  const now = Math.floor(Date.now() / 1000);
  const [
    claim,
    devices,
    pushDevices,
    unread,
    pushSubscription,
    securityAlerts,
    watches,
    savedStories
  ] = await Promise.all([
    c.env.DB.prepare("SELECT prefs_json FROM claims WHERE username = ?")
      .bind(session.username)
      .first<{ prefs_json: string }>(),
    c.env.DB.prepare(
      "SELECT device_id, label, created_at, last_seen_at FROM claim_tokens WHERE username = ? ORDER BY created_at DESC"
    )
      .bind(session.username)
      .all<{
        device_id: string;
        label: string | null;
        created_at: number;
        last_seen_at: number | null;
      }>(),
    c.env.DB.prepare(
      "SELECT DISTINCT device_id FROM push_subs WHERE username = ? AND disabled_at IS NULL"
    )
      .bind(session.username)
      .all<{ device_id: string }>(),
    getUnreadCount(c.env, session.username),
    c.env.DB.prepare(
      "SELECT id FROM push_subs WHERE username = ? AND device_id = ? AND disabled_at IS NULL LIMIT 1"
    )
      .bind(session.username, session.deviceId)
      .first<{ id: number }>(),
    c.env.DB.prepare(
      "SELECT kind, created_at FROM security_alerts WHERE username = ? ORDER BY created_at DESC LIMIT 5"
    )
      .bind(session.username)
      .all<{ kind: string; created_at: number }>(),
    c.env.DB.prepare(
      "SELECT story_id, story_title, expires_at FROM watched_stories WHERE username = ? AND expires_at > ? ORDER BY created_at DESC"
    )
      .bind(session.username, now)
      .all<{ story_id: number; story_title: string | null; expires_at: number }>(),
    c.env.DB.prepare(
      "SELECT story_id, story_title FROM saved_stories WHERE username = ? ORDER BY created_at DESC"
    )
      .bind(session.username)
      .all<{ story_id: number; story_title: string | null }>()
  ]);
  const topicSubscriptions =
    c.env.TOPIC_CLASSIFY_ENABLED === "1"
      ? await c.env.DB.prepare("SELECT topic_id FROM topic_subscriptions WHERE username = ?")
          .bind(session.username)
          .all<{ topic_id: string }>()
      : { results: [] as Array<{ topic_id: string }> };
  const subscribedTopics = new Set((topicSubscriptions.results ?? []).map((row) => row.topic_id));
  return c.html(
    renderSettingsPage({
      username: session.username,
      verified: session.verifiedAt !== null,
      prefs: parsePreferences(claim?.prefs_json),
      devices: (devices.results ?? []).map((device) => ({
        deviceId: device.device_id,
        label: device.label,
        createdAt: device.created_at,
        lastSeenAt: device.last_seen_at,
        current: device.device_id === session.deviceId,
        pushEnabled: (pushDevices.results ?? []).some(
          (pushDevice) => pushDevice.device_id === device.device_id
        )
      })),
      watches: [
        ...(watches.results ?? []).map((watch) => ({
          storyId: watch.story_id,
          storyTitle: watch.story_title,
          kind: "watch" as const,
          expiresAt: watch.expires_at
        })),
        ...(savedStories.results ?? []).map((saved) => ({
          storyId: saved.story_id,
          storyTitle: saved.story_title,
          kind: "saved" as const,
          expiresAt: 0
        }))
      ],
      unread,
      csrfToken: session.csrf,
      pushPublicKey:
        pushConfigured(c.env) && (await vapidKeyPairValid(c.env))
          ? c.env.VAPID_PUBLIC_KEY
          : undefined,
      pushSubscribed: Boolean(pushSubscription),
      securityAlerts: (securityAlerts.results ?? []).map((alert) => ({
        kind: alert.kind,
        createdAt: alert.created_at
      })),
      topics: TOPICS.map((topic) => ({
        id: topic.id,
        label: topic.label,
        subscribed: subscribedTopics.has(topic.id)
      })),
      topicsEnabled: c.env.TOPIC_CLASSIFY_ENABLED === "1"
    })
  );
});

pages.post("/watch/remove", noindex, privateNoStore, csrfGuard, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.redirect("/claim", 303);
  }

  const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, string | File>;
  const cookie = getCookie(c, csrfCookieName(c.env)) ?? "";
  const supplied = typeof form.csrf === "string" ? form.csrf : "";
  if (!cookie || !supplied || !constantTimeEqual(cookie, supplied)) {
    return c.text("Invalid CSRF token", 403);
  }

  const storyId = parsePositiveInt(typeof form.storyId === "string" ? form.storyId : undefined);
  const section = form.kind === "saved" ? "saved-threads" : "watched-threads";
  if (storyId) {
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM watched_stories WHERE username = ? AND story_id = ?").bind(
        session.username,
        storyId
      ),
      c.env.DB.prepare("DELETE FROM saved_stories WHERE username = ? AND story_id = ?").bind(
        session.username,
        storyId
      ),
      c.env.DB.prepare("DELETE FROM watch_pending WHERE username = ? AND story_id = ?").bind(
        session.username,
        storyId
      )
    ]);
  }

  return c.redirect(`/settings#${section}`, 303);
});

pages.post("/settings/topics", noindex, privateNoStore, csrfGuard, async (c) => {
  const session = await getSession(c);
  if (!session || session.verifiedAt === null) {
    return c.redirect("/claim", 303);
  }
  if (c.env.TOPIC_CLASSIFY_ENABLED !== "1") {
    return c.redirect("/settings", 303);
  }

  const form = await c.req.raw.formData().catch(() => null);
  const cookie = getCookie(c, csrfCookieName(c.env)) ?? "";
  const supplied = form?.get("csrf");
  if (!form || typeof supplied !== "string" || !cookie || !constantTimeEqual(cookie, supplied)) {
    return c.text("Invalid CSRF token", 403);
  }

  const valid = new Set(TOPICS.map((topic) => topic.id));
  let maxSubscriptions: number;
  try {
    maxSubscriptions = loadTopicConfig(c.env).maxSubscriptionsPerUser;
  } catch {
    maxSubscriptions = TOPIC.maxSubscriptionsPerUser;
  }
  const selected = [
    ...new Set(form.getAll("topic").filter((value): value is string => typeof value === "string"))
  ]
    .filter((id) => valid.has(id))
    .slice(0, maxSubscriptions);

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM topic_subscriptions WHERE username = ?").bind(session.username),
    ...selected.map((topicId) =>
      c.env.DB.prepare(
        "INSERT OR IGNORE INTO topic_subscriptions (username, topic_id) VALUES (?, ?)"
      ).bind(session.username, topicId)
    )
  ]);

  return c.redirect("/settings#topic-subscriptions", 303);
});

pages.get("/notifications", noindex, privateNoStore, async (c) => {
  await recordPushClick(c);
  const session = await getSession(c);
  if (!session) {
    return c.html(renderInboxSignedOut());
  }

  const requestedFilter = c.req.query("filter");
  const filter: InboxFilter =
    requestedFilter === "unread" || requestedFilter === "dismissed" || requestedFilter === "topics"
      ? requestedFilter
      : "all";
  const before = parsePositiveInt(c.req.query("before"));
  const csrfToken = session.csrf;

  if (filter === "topics" && c.env.TOPIC_CLASSIFY_ENABLED !== "1") {
    return c.redirect("/notifications", 303);
  }

  if (filter === "topics") {
    const [{ rows, items, hasMore, nextBefore }, unread] = await Promise.all([
      listTopicDigests(c.env, session.username, before),
      getUnreadCount(c.env, session.username)
    ]);

    return c.html(
      renderTopicsPage({
        username: session.username,
        filter,
        before,
        rows,
        items,
        hasMore,
        nextBefore,
        unread,
        csrfToken,
        verified: session.verifiedAt !== null,
        topicsEnabled: c.env.TOPIC_CLASSIFY_ENABLED === "1"
      })
    );
  }

  const [{ rows, hasMore, nextBefore }, unread] = await Promise.all([
    listNotifications(c.env, session.username, filter, before),
    getUnreadCount(c.env, session.username)
  ]);

  return c.html(
    renderInboxPage({
      username: session.username,
      filter,
      before,
      rows,
      hasMore,
      nextBefore,
      unread,
      csrfToken,
      verified: session.verifiedAt !== null,
      topicsEnabled: c.env.TOPIC_CLASSIFY_ENABLED === "1"
    })
  );
});

pages.post("/notifications/read-all", noindex, privateNoStore, csrfGuard, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.redirect("/notifications", 303);
  }

  const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, string | File>;
  const cookie = getCookie(c, csrfCookieName(c.env)) ?? "";
  const supplied = typeof form.csrf === "string" ? form.csrf : "";

  if (!cookie || !constantTimeEqual(cookie, supplied)) {
    return c.json({ error: "csrf_token_mismatch" }, 403);
  }

  const now = Math.floor(Date.now() / 1000);
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE notifications SET read_at = ? WHERE username = ? AND read_at IS NULL AND dismissed_at IS NULL AND deleted_at IS NULL"
    ).bind(now, session.username),
    c.env.DB.prepare(
      `UPDATE topic_digests
          SET read_at = COALESCE(read_at, ?)
        WHERE username = ?
          AND read_at IS NULL
          AND dismissed_at IS NULL
          AND deleted_at IS NULL
          AND story_count > 0`
    ).bind(now, session.username)
  ]);

  return c.redirect("/notifications", 303);
});

pages.post("/notifications/topics", noindex, privateNoStore, csrfGuard, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.redirect("/notifications?filter=topics", 303);
  }

  const form = await c.req.raw.formData().catch(() => null);
  const cookie = getCookie(c, csrfCookieName(c.env)) ?? "";
  const supplied = form?.get("csrf");
  if (!form || typeof supplied !== "string" || !cookie || !constantTimeEqual(cookie, supplied)) {
    return c.text("Invalid CSRF token", 403);
  }

  const idValue = form.get("id");
  const id = parsePositiveInt(typeof idValue === "string" ? idValue : undefined);
  const action = form.get("action");
  if (
    !id ||
    (action !== "read" && action !== "dismiss" && action !== "restore" && action !== "delete")
  ) {
    return c.redirect("/notifications?filter=topics", 303);
  }

  const now = Math.floor(Date.now() / 1000);
  if (action === "read") {
    await c.env.DB.prepare(
      "UPDATE topic_digests SET read_at = COALESCE(read_at, ?) WHERE id = ? AND username = ? AND deleted_at IS NULL"
    )
      .bind(now, id, session.username)
      .run();
  } else if (action === "dismiss") {
    await c.env.DB.prepare(
      "UPDATE topic_digests SET dismissed_at = ? WHERE id = ? AND username = ? AND deleted_at IS NULL"
    )
      .bind(now, id, session.username)
      .run();
  } else if (action === "delete") {
    await c.env.DB.prepare(
      "UPDATE topic_digests SET deleted_at = ? WHERE id = ? AND username = ? AND deleted_at IS NULL"
    )
      .bind(now, id, session.username)
      .run();
  } else {
    await c.env.DB.prepare(
      "UPDATE topic_digests SET dismissed_at = NULL WHERE id = ? AND username = ? AND deleted_at IS NULL"
    )
      .bind(id, session.username)
      .run();
  }

  return c.redirect("/notifications?filter=topics", 303);
});

pages.post("/notifications/topics/dismiss-all", noindex, privateNoStore, csrfGuard, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.redirect("/notifications?filter=topics", 303);
  }

  const form = await c.req.raw.formData().catch(() => null);
  const cookie = getCookie(c, csrfCookieName(c.env)) ?? "";
  const supplied = form?.get("csrf");
  if (!form || typeof supplied !== "string" || !cookie || !constantTimeEqual(cookie, supplied)) {
    return c.text("Invalid CSRF token", 403);
  }

  await c.env.DB.prepare(
    `UPDATE topic_digests
        SET dismissed_at = ?
      WHERE username = ?
        AND dismissed_at IS NULL
        AND deleted_at IS NULL
        AND story_count > 0`
  )
    .bind(Math.floor(Date.now() / 1000), session.username)
    .run();

  return c.redirect("/notifications?filter=topics", 303);
});

pages.post("/notifications/topics/unsubscribe", noindex, privateNoStore, csrfGuard, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.redirect("/claim", 303);
  }

  const form = await c.req.raw.formData().catch(() => null);
  const cookie = getCookie(c, csrfCookieName(c.env)) ?? "";
  const supplied = form?.get("csrf");
  if (!form || typeof supplied !== "string" || !cookie || !constantTimeEqual(cookie, supplied)) {
    return c.text("Invalid CSRF token", 403);
  }

  const topicId = form.get("topic");
  if (typeof topicId === "string" && TOPICS.some((topic) => topic.id === topicId)) {
    await c.env.DB.prepare("DELETE FROM topic_subscriptions WHERE username = ? AND topic_id = ?")
      .bind(session.username, topicId)
      .run();
  }

  return c.redirect("/notifications?filter=topics", 303);
});

pages.get("/user", noindex, (c) =>
  c.html(
    renderNotImplementedPage(
      "User profiles",
      "User pages are planned for a later milestone.",
      c.req.path
    ),
    501
  )
);

pages.get("/threads", noindex, (c) =>
  c.html(
    renderNotImplementedPage(
      "Threads",
      "The threads view is planned for a later milestone.",
      c.req.path
    ),
    501
  )
);

pages.get("/login", (c) => c.redirect(`${HN_ORIGIN}/login`, 302));
pages.post("/logout", privateNoStore, csrfGuard, async (c) => {
  const session = await getSession(c);
  if (!session) {
    return c.redirect("/", 303);
  }

  const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, string | File>;
  const cookie = getCookie(c, csrfCookieName(c.env)) ?? "";
  const supplied = typeof form.csrf === "string" ? form.csrf : "";

  if (!cookie || !constantTimeEqual(cookie, supplied)) {
    return c.json({ error: "csrf_token_mismatch" }, 403);
  }

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM claim_tokens WHERE token_hash = ?").bind(session.tokenHash),
    c.env.DB.prepare(
      "DELETE FROM push_clicks WHERE subscription_id IN (SELECT id FROM push_subs WHERE username = ? AND device_id = ?)"
    ).bind(session.username, session.deviceId),
    c.env.DB.prepare("DELETE FROM push_subs WHERE username = ? AND device_id = ?").bind(
      session.username,
      session.deviceId
    )
  ]);
  clearSessionCookies(c);

  return c.redirect("/", 303);
});
pages.get("/submit", (c) => c.redirect(`${HN_ORIGIN}/submit`, 302));
pages.get("/vote", (c) => c.redirect(`${HN_ORIGIN}/vote${new URL(c.req.url).search}`, 302));
pages.get("/favorite", (c) => c.redirect(`${HN_ORIGIN}/favorite${new URL(c.req.url).search}`, 302));
pages.get("/favorites", (c) => c.redirect(`${HN_ORIGIN}/favorites`, 302));

pages.onError((error, c) => {
  log("error", "page_render_failed", {
    requestId: c.get("requestId"),
    path: c.req.path,
    error: errorMessage(error)
  });
  return c.html(renderErrorPage(), 500);
});
