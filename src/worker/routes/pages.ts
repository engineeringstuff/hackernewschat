import { Hono } from "hono";
import type { Context } from "hono";
import { HN_ORIGIN, RATE_LIMITS, TTL } from "../../shared/config";
import { etagFor, etagMatches } from "../../shared/crypto";
import type { AppEnv, Env } from "../../shared/env";
import { fetchItem, fetchTree, TreeTooLargeError } from "../../shared/hn";
import { parsePositiveInt } from "../../shared/ids";
import { MAX_PAGE, PAGE_SIZE } from "../../shared/lists";
import type { ListSnapshot } from "../../shared/lists";
import { errorMessage, log } from "../../shared/log";
import { RENDER_VERSION, SANITIZER_VERSION } from "../../shared/version";
import { clearSessionCookies, constantTimeEqual, csrfCookieName, getSession } from "../identity";
import {
  getUnreadCount,
  listNotifications,
  renderClaimPage,
  renderInboxPage,
  renderInboxSignedOut,
  renderPairPage,
  renderRecoverPage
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
  renderNotImplementedPage
} from "../render";
import { pushConfigured, vapidKeyPairValid } from "../../shared/push";
import { recordPushClick } from "../push";
import { renderDmcaPage, renderPrivacyPage, renderSecurityPage, renderTermsPage } from "../legal";
import { renderLlmsTxt, renderRobots, renderSitemap } from "../../shared/seo";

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

function listVariant(path: string, name: "topstories" | "newest"): string {
  if (name === "newest") {
    return "newest";
  }

  return path === "/" ? "home" : "news";
}

async function loadSnapshot(env: Env, name: "topstories" | "newest"): Promise<ListSnapshot | null> {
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

async function handleList(c: Context<AppEnv>, name: "topstories" | "newest"): Promise<Response> {
  const page = parsePage(c.req.query("p"));
  if (page === null) {
    return c.text("Invalid page", 400);
  }

  if (page > MAX_PAGE) {
    return c.html(renderNotFoundPage(c.req.path), 404);
  }

  const variant = listVariant(c.req.path, name);
  const origin = siteOrigin(c);
  const key = cacheKey(c.env.ENVIRONMENT, "html", origin, `list:${name}:${variant}`, page);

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
            siteOrigin: origin
          })
        );
      }

      const totalPages = Math.max(1, Math.ceil(snapshot.items.length / PAGE_SIZE));
      if (page > totalPages) {
        return c.html(renderNotFoundPage(c.req.path), 404);
      }

      const etag = await etagFor(
        `${RENDER_VERSION}:${SANITIZER_VERSION}:list:${origin}:${variant}:${page}:${JSON.stringify(snapshot.items)}`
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
          siteOrigin: origin
        })
      );
    },
    c.req.raw
  );
}

pages.get("/", (c) => handleList(c, "topstories"));
pages.get("/about", (c) => c.html(renderAboutPage(siteOrigin(c))));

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

pages.get("/llms.txt", (c) =>
  cachedResponse(cacheKey(c.env.ENVIRONMENT, "seo", siteOrigin(c), "llms"), TTL.seo, async () =>
    c.body(renderLlmsTxt(siteOrigin(c)), 200, {
      "Content-Type": "text/plain; charset=utf-8"
    })
  )
);

pages.get("/news", (c) => handleList(c, "topstories"));
pages.get("/newest", (c) => handleList(c, "newest"));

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

    return cachedResponse(
      cacheKey(c.env.ENVIRONMENT, "html", origin, "item", id),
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
        const etag = await etagFor(
          `${RENDER_VERSION}:${SANITIZER_VERSION}:item:${origin}:${c.req.path}:${id}:${JSON.stringify(tree)}:${JSON.stringify(storyMeta)}`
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
            siteOrigin: origin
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
  const [claim, devices, pushDevices, unread, pushSubscription, securityAlerts, watches] =
    await Promise.all([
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
        .all<{ story_id: number; story_title: string | null; expires_at: number }>()
    ]);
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
      watches: (watches.results ?? []).map((watch) => ({
        storyId: watch.story_id,
        storyTitle: watch.story_title,
        expiresAt: watch.expires_at
      })),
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
      }))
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
  if (storyId) {
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM watched_stories WHERE username = ? AND story_id = ?").bind(
        session.username,
        storyId
      ),
      c.env.DB.prepare("DELETE FROM watch_pending WHERE username = ? AND story_id = ?").bind(
        session.username,
        storyId
      )
    ]);
  }

  return c.redirect("/settings#watched-threads", 303);
});

pages.get("/notifications", noindex, privateNoStore, async (c) => {
  await recordPushClick(c);
  const session = await getSession(c);
  if (!session) {
    return c.html(renderInboxSignedOut());
  }

  const requestedFilter = c.req.query("filter");
  const filter: InboxFilter =
    requestedFilter === "unread" || requestedFilter === "dismissed" ? requestedFilter : "all";
  const before = parsePositiveInt(c.req.query("before"));
  const [{ rows, hasMore, nextBefore }, unread] = await Promise.all([
    listNotifications(c.env, session.username, filter, before),
    getUnreadCount(c.env, session.username)
  ]);
  const csrfToken = session.csrf;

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
      verified: session.verifiedAt !== null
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

  await c.env.DB.prepare(
    "UPDATE notifications SET read_at = ? WHERE username = ? AND read_at IS NULL AND dismissed_at IS NULL AND deleted_at IS NULL"
  )
    .bind(Math.floor(Date.now() / 1000), session.username)
    .run();

  return c.redirect("/notifications", 303);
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
