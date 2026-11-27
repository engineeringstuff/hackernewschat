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
import { normaliseEmail } from "../../shared/waitlist";
import { cacheKey, cachedJson, cachedResponse } from "../cache";
import { buildCommentTree } from "../comments";
import { csrfGuard, noindex } from "../middleware";
import { rateLimit } from "../rate-limit";
import {
  renderErrorPage,
  renderItemPage,
  renderItemUnavailablePage,
  renderListPage,
  renderNotFoundPage,
  renderNotificationsPage,
  renderNotImplementedPage,
  renderWaitlistPage
} from "../render";
import { saveWaitlistEmail } from "../waitlist";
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

        return c.html(
          renderItemPage({
            id,
            story,
            tree,
            storyId: headerId,
            comments,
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

pages.get("/waitlist", (c) =>
  c.html(
    renderWaitlistPage({
      currentPath: c.req.path,
      status: c.req.query("status"),
      error: c.req.query("error")
    })
  )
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

    const email = normaliseEmail(form.email);
    if (!email) {
      return c.redirect("/waitlist?error=invalid", 303);
    }

    await saveWaitlistEmail(c.env, email);
    return c.redirect("/waitlist?status=ok", 303);
  }
);

pages.get("/notifications", noindex, (c) => c.html(renderNotificationsPage(c.req.path)));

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
pages.get("/logout", (c) => c.redirect(`${HN_ORIGIN}/logout`, 302));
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
