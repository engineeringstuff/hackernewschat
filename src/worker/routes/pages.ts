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
import { normalizeEmail } from "../../shared/waitlist";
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
import { getCookie, setCookie } from "hono/cookie";
import { csrfGuard, noindex, privateNoStore } from "../middleware";
import { rateLimit } from "../rate-limit";
import {
  renderErrorPage,
  renderItemPage,
  renderItemUnavailablePage,
  renderListPage,
  renderNotFoundPage,
  renderNotImplementedPage,
  renderWaitlistPage
} from "../render";
import { pushConfigured, vapidKeyPairValid } from "../../shared/push";
import { recordPushClick } from "../push";
import {
  deleteWaitlistEmail,
  saveWaitlistEmail,
  verifyWaitlistDelete,
  waitlistCookieName
} from "../waitlist";
import { renderDmcaPage, renderPrivacyPage, renderSecurityPage, renderTermsPage } from "../legal";

export const pages = new Hono<AppEnv>();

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
  const key = cacheKey("html", `list:${name}:${variant}`, page);

  return cachedResponse(
    key,
    TTL.listHtml,
    async () => {
      const snapshot = await cachedJson<ListSnapshot | null>(
        cacheKey("snapshot", name),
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
            currentPath: c.req.path
          })
        );
      }

      const totalPages = Math.max(1, Math.ceil(snapshot.items.length / PAGE_SIZE));
      if (page > totalPages) {
        return c.html(renderNotFoundPage(c.req.path), 404);
      }

      const etag = await etagFor(
        `${RENDER_VERSION}:${SANITIZER_VERSION}:list:${variant}:${page}:${JSON.stringify(snapshot.items)}`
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
          currentPath: c.req.path
        })
      );
    },
    c.req.raw
  );
}

pages.get("/", (c) => handleList(c, "topstories"));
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

    return cachedResponse(
      cacheKey("html", "item", id),
      TTL.itemHtml,
      async () => {
        let tree;

        try {
          tree = await cachedJson(cacheKey("tree", id), TTL.tree, () => fetchTree(c.env, id));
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
          ? await cachedJson(cacheKey("item-story", storyId), TTL.meta, async () => {
              try {
                return await fetchItem(c.env, storyId);
              } catch {
                return null;
              }
            })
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
          `${RENDER_VERSION}:${SANITIZER_VERSION}:item:${c.req.path}:${id}:${JSON.stringify(tree)}:${JSON.stringify(storyMeta)}`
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
            currentPath: c.req.path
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

pages.get("/privacy", (c) => c.html(renderPrivacyPage(c.req.path)));
pages.get("/terms", (c) => c.html(renderTermsPage(c.req.path)));
pages.get("/security", (c) => c.html(renderSecurityPage(c.req.path)));
pages.get("/dmca", (c) => c.html(renderDmcaPage(c.req.path)));

pages.get("/waitlist", (c) => {
  const deleteCode = getCookie(c, "waitlist_code");
  if (deleteCode) {
    setCookie(c, "waitlist_code", "", {
      path: "/",
      maxAge: 0,
      httpOnly: true,
      secure: new URL(c.req.url).protocol === "https:",
      sameSite: "Lax"
    });
  }
  return c.html(
    renderWaitlistPage({
      currentPath: c.req.path,
      status: c.req.query("status"),
      error: c.req.query("error"),
      deleteCode
    })
  );
});

pages.post(
  "/waitlist/delete",
  rateLimit("waitlist", RATE_LIMITS.waitlist.limit, RATE_LIMITS.waitlist.windowMs),
  async (c) => {
    const form = await c.req.parseBody().catch(() => null);
    const email = normalizeEmail(typeof form?.email === "string" ? form.email : undefined);
    const cookieToken = email ? (getCookie(c, await waitlistCookieName(email)) ?? "") : "";
    const submittedCode = typeof form?.code === "string" ? form.code.trim() : "";
    const token = submittedCode || cookieToken;
    if (!email || !token || !(await verifyWaitlistDelete(c.env, email, token))) {
      return c.redirect("/waitlist?error=not_removable", 303);
    }
    await deleteWaitlistEmail(c.env, email);
    if (email) {
      setCookie(c, await waitlistCookieName(email), "", {
        path: "/",
        maxAge: 0,
        httpOnly: true,
        secure: new URL(c.req.url).protocol === "https:",
        sameSite: "Lax"
      });
    }
    return c.redirect("/waitlist?status=removed", 303);
  }
);

pages.post(
  "/waitlist",
  rateLimit("waitlist", RATE_LIMITS.waitlist.limit, RATE_LIMITS.waitlist.windowMs),
  csrfGuard,
  async (c) => {
    let form: Record<string, string | File>;

    try {
      form = await c.req.parseBody();
    } catch {
      return c.redirect("/waitlist?error=invalid", 303);
    }

    const email = normalizeEmail(form.email);
    if (!email) {
      return c.redirect("/waitlist?error=invalid", 303);
    }

    const deleteToken = await saveWaitlistEmail(c.env, email);
    if (deleteToken) {
      setCookie(c, await waitlistCookieName(email), deleteToken, {
        path: "/",
        maxAge: 365 * 24 * 60 * 60,
        httpOnly: true,
        secure: new URL(c.req.url).protocol === "https:",
        sameSite: "Lax"
      });
      setCookie(c, "waitlist_code", deleteToken, {
        path: "/",
        maxAge: 60,
        httpOnly: true,
        secure: new URL(c.req.url).protocol === "https:",
        sameSite: "Lax"
      });
    }
    return c.html(
      renderWaitlistPage({
        currentPath: "/waitlist",
        status: "ok",
        deleteCode: deleteToken ?? undefined
      })
    );
  }
);

pages.post("/claim", privateNoStore, (c) =>
  c.html(
    renderNotImplementedPage(
      "JavaScript required",
      "Enable JavaScript to claim and verify a username.",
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
    renderNotImplementedPage("JavaScript required", "Enable JavaScript to pair a device.", "/pair"),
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

  const [claim, devices, pushDevices, unread, pushSubscription, securityAlerts] = await Promise.all(
    [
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
        .all<{ kind: string; created_at: number }>()
    ]
  );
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
