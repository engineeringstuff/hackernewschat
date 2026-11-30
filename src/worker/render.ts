import { html, raw } from "hono/html";
import { HN_ORIGIN } from "../shared/config";
import { relativeTime } from "../shared/time";
import { PAGE_SIZE } from "../shared/lists";
import type { ListSnapshot, StorySummary } from "../shared/lists";
import type { AlgoliaItem, HnItem } from "../shared/hn";
import type { CommentNode, CommentTree } from "./comments";

const SITE_NAME = "Hack and Chat";

interface DocumentOptions {
  title: string;
  description?: string;
  body: string;
  currentPath?: string;
  canonicalPath?: string;
  noindex?: boolean;
}

function navLink(
  href: string,
  label: string,
  currentPath: string,
  soon = false,
  unread = false
): string {
  const active =
    href === "/news"
      ? currentPath === "/" || currentPath === "/news"
      : href === "/"
        ? currentPath === "/"
        : currentPath === href || currentPath.startsWith(`${href}/`);

  return html`<a href="${href}" ${active ? raw(' aria-current="page"') : ""}>
    ${label}${soon ? html` <span class="soon">soon</span>` : ""}${
      unread ? html`<span id="unread-badge" class="unread-badge" hidden></span>` : ""
    }
  </a>`.toString();
}

export function documentShell(options: DocumentOptions): string {
  const description =
    options.description ?? "Unofficial Hacker News client - receive Push Notifications on replies.";
  const currentPath = options.currentPath ?? "";
  const canonicalPath = options.canonicalPath;

  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${options.title}</title>
        <meta name="description" content="${description}" />
        ${options.noindex ? raw('<meta name="robots" content="noindex, nofollow" />') : ""}
        <meta property="og:site_name" content="${SITE_NAME}" />
        <meta property="og:title" content="${options.title}" />
        <meta property="og:description" content="${description}" />
        <meta property="og:type" content="website" />
        <meta name="twitter:card" content="summary" />
        ${canonicalPath ? html`<link rel="canonical" href="${canonicalPath}" /><meta property="og:url" content="${canonicalPath}" />` : ""}
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="icon" sizes="192x192" href="/icon-192.png" type="image/png" />
        <link rel="icon" sizes="32x32" href="/favicon-32.png" type="image/png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <script src="/theme-init.js"></script>
        <link rel="stylesheet" href="/styles.css" />
        <meta id="theme-color" name="theme-color" content="#2dd4bf" />
      </head>
      <body>
        <a class="skip-link" href="#main">Skip to content</a>
        <header class="site-header">
          <a class="brand" href="/">${SITE_NAME}</a>
          <nav aria-label="Primary">
            ${raw(navLink("/news", "Top", currentPath))}
            ${raw(navLink("/newest", "Newest", currentPath))}
            ${raw(navLink("/notifications", "Inbox", currentPath, false, true))}
          </nav>
          <div class="header-actions">
            <a id="auth-action" class="auth-button" href="/claim">Log in</a>
            <button
              id="theme-toggle"
              class="theme-toggle"
              type="button"
              aria-label="Switch to dark mode"
            >
              Dark mode
            </button>
            <button
              id="install-app"
              class="install-button"
              type="button"
              title="Install Hack and Chat"
              hidden
            >
              Install app
            </button>
          </div>
        </header>
        <div class="site-notice">
          <span>Unofficial Hacker News client - receive Push Notifications on replies.</span>
        </div>
        <p id="ios-install" class="install-note muted" hidden>
          On iPhone or iPad, use Share → Add to Home Screen.
        </p>
        <p id="desktop-install" class="install-note muted" hidden></p>
        <main id="main" tabindex="-1">${raw(options.body)}</main>
        <div id="live-region" class="sr-only" aria-live="polite" aria-atomic="true"></div>
        <footer class="site-footer">
          <p>Unofficial Hacker News client. Not affiliated with Y Combinator.</p>
          <p><a href="${HN_ORIGIN}" rel="noreferrer">Hacker News</a></p>
          <nav class="footer-links" aria-label="Site links">
            <a href="/claim">Link username</a>
            <a href="/recover">Recover access</a>
            <a href="/waitlist">Join the waitlist</a>
            <a href="/settings">Settings</a>
            <a href="/privacy">Privacy</a>
            <a href="/terms">Terms</a>
            <a href="/security">Security</a>
            <a href="/dmca">DMCA</a>
          </nav>
        </footer>
        <script src="/app.js" defer></script>
      </body>
    </html>`.toString();
}

function safeExternalUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return value;
    }
  } catch {
    return null;
  }

  return null;
}

function storyHref(item: StorySummary): { href: string; external: boolean } {
  const safeUrl = item.url ? safeExternalUrl(item.url) : null;
  if (safeUrl) {
    return { href: safeUrl, external: true };
  }

  return { href: `/item?id=${item.id}`, external: false };
}

function storyRow(item: StorySummary, rank: number): string {
  const { href, external } = storyHref(item);
  const points = item.score ?? 0;
  const comments = item.descendants ?? 0;
  const author = item.by ?? "unknown";
  const age = item.time ? relativeTime(item.time) : "";
  const commentsLabel = comments > 0 ? `${comments} comments` : "discuss";

  let domain = "";
  if (external && item.url) {
    try {
      domain = new URL(item.url).hostname;
    } catch {
      domain = "";
    }
  }

  return html`<li class="story">
    <span class="rank">${rank}.</span>
    <div class="story-body">
      <a class="story-title" href="${href}" ${external ? raw(' rel="noreferrer"') : ""}>
        ${item.title}
      </a>
      ${
        domain
          ? html` <span class="domain"
              >(${domain})${external ? html`<span class="external-mark" aria-hidden="true">&nbsp;↗</span><span class="sr-only"> (opens external site)</span>` : ""}</span
            >`
          : ""
      }
      <p class="meta">
        ${points} ${points === 1 ? "point" : "points"} by ${author}${age ? ` ${age}` : ""}
      </p>
    </div>
    <a class="story-comments" href="/item?id=${item.id}">${commentsLabel}</a>
  </li>`.toString();
}

function renderPagination(page: number, totalPages: number, basePath: string): string {
  if (totalPages <= 1) {
    return "";
  }

  const previous =
    page > 1
      ? html`<a href="${basePath}?p=${page - 1}" rel="prev">Previous</a>`
      : html`<span class="pagination-disabled">Previous</span>`;

  const next =
    page < totalPages
      ? html`<a href="${basePath}?p=${page + 1}" rel="next">Next</a>`
      : html`<span class="pagination-disabled">Next</span>`;

  return html`<nav class="pagination" aria-label="Pagination">
    ${previous} <span class="muted">Page ${page} of ${totalPages}</span> ${next}
  </nav>`.toString();
}

export interface ListPageOptions {
  name: "topstories" | "newest";
  page: number;
  snapshot: ListSnapshot | null;
  currentPath: string;
}

export function renderListPage(options: ListPageOptions): string {
  const heading = options.name === "newest" ? "Newest stories" : "Top stories";
  const paginationBase = options.name === "newest" ? "/newest" : "/news";
  const canonicalPath =
    options.currentPath === "/" && options.page === 1
      ? "/"
      : options.page === 1
        ? paginationBase
        : `${paginationBase}?p=${options.page}`;
  const start = (options.page - 1) * PAGE_SIZE;
  const items = options.snapshot?.items.slice(start, start + PAGE_SIZE) ?? [];
  const totalPages = options.snapshot
    ? Math.max(1, Math.ceil(options.snapshot.items.length / PAGE_SIZE))
    : 1;

  const rows = items.map((item, index) => storyRow(item, start + index + 1)).join("");
  const showIntro = options.currentPath === "/" && options.page === 1;

  const body = html`<div class="list-page">
    <section class="page-heading">
      <h1>${heading}</h1>
      <p class="muted">Headlines open the original article; comments open the discussion.</p>
    </section>
    ${
      showIntro
        ? html`<aside class="home-intro">
            <p>
              <strong>Follow your replies.</strong> Link your public Hacker News username for a
              private inbox when someone replies — no password required.
              <a href="/notifications">Open your inbox</a> ·
              <a href="/waitlist">Join the waitlist</a>
            </p>
          </aside>`
        : ""
    }
    ${
      items.length > 0
        ? html`<ol class="story-list" start="${start + 1}">
            ${raw(rows)}
          </ol>`
        : html`<p class="notice">The ranked list is temporarily unavailable.</p>
            <p class="muted"><a href="/claim">Set up your inbox</a>.</p>`
    }
    ${raw(renderPagination(options.page, totalPages, paginationBase))}
  </div>`.toString();

  return documentShell({
    title: `${heading} | ${SITE_NAME}`,
    body,
    currentPath: options.currentPath,
    canonicalPath
  });
}

function renderComment(node: CommentNode, storyId: number, depth = 0): string {
  const author = node.author
    ? html`<a href="${HN_ORIGIN}/user?id=${encodeURIComponent(node.author)}" rel="noreferrer"
        >${node.author}</a
      >`
    : html`<span class="muted">unknown</span>`;
  const body = node.deleted ? html`<p class="muted">[deleted]</p>` : raw(node.text);
  const parent =
    node.parentId !== null && node.parentId !== storyId
      ? html` | <a href="/item?id=${node.parentId}">parent</a>`
      : "";
  const firstChild = node.children[0];
  const replies =
    node.children.length === 0 || !firstChild
      ? ""
      : depth >= 5
        ? html`<p class="comment-continue">
            <a href="/item?id=${firstChild.id}"
              >Continue this thread (${node.children.length} replies) →</a
            >
          </p>`
        : html`<details class="comment-replies" open>
            <summary>Replies (${node.children.length})</summary>
            <ol class="comment-list">
              ${raw(
                node.children.map((child) => renderComment(child, storyId, depth + 1)).join("")
              )}
            </ol>
          </details>`;

  return html`<li class="comment" id="comment-${node.id}">
    <div class="comment-meta">
      ${author} |
      <a href="/item?id=${node.id}"
        ><time datetime="${new Date(node.createdAt * 1000).toISOString()}"
          >${relativeTime(node.createdAt)}</time
        ></a
      >
      ${parent} |
      <a href="/reply?id=${node.id}" rel="noreferrer"
        >reply on HN<span class="external-mark" aria-hidden="true">&nbsp;↗</span
        ><span class="sr-only"> (opens Hacker News)</span></a
      >
    </div>
    <div class="comment-text">${body}</div>
    ${replies}
  </li>`.toString();
}

export interface ItemPageOptions {
  id: number;
  story: HnItem | null;
  tree: AlgoliaItem;
  storyId: number;
  comments: CommentTree;
  liveEtag?: string | null;
  lastCommentId?: number;
  lastCommentCreatedAt?: number;
  currentPath: string;
}

export function renderItemPage(options: ItemPageOptions): string {
  const title = options.story?.title ?? options.tree.title ?? `Thread ${options.id}`;
  const author = options.story?.by ?? options.tree.author ?? "unknown";
  const points = options.story?.score ?? options.tree.points ?? 0;
  const descendants = options.story?.descendants ?? 0;
  const age = options.story?.time ? relativeTime(options.story.time) : "";
  const isStoryPage = options.tree.type === "story";
  const notIndexed =
    isStoryPage && !options.comments.truncated
      ? Math.max(0, descendants - options.comments.total)
      : 0;
  const hnUrl = `${HN_ORIGIN}/item?id=${options.storyId}`;
  const externalUrl = options.story?.url ? safeExternalUrl(options.story.url) : null;
  const domain = externalUrl ? new URL(externalUrl).hostname : null;
  const titleLink = externalUrl
    ? html`<a href="${externalUrl}" rel="noreferrer"
        >${title}<span class="external-mark" aria-hidden="true">&nbsp;↗</span
        ><span class="sr-only"> (opens external site)</span></a
      >`
    : html`<a href="${hnUrl}" rel="noreferrer">${title}</a>`;
  const commentsHeading = isStoryPage
    ? notIndexed > 0
      ? "Comments loaded"
      : "Comments"
    : "Comment thread";

  const body = html`<article class="thread">
    <p class="breadcrumb"><a href="/">← Top stories</a></p>
    <header class="page-heading">
      <h1>${titleLink}</h1>
      <p class="meta">
        ${points} ${points === 1 ? "point" : "points"} by ${author}${age ? ` ${age}` : ""} |
        ${
          domain && externalUrl
            ? html`<a href="${externalUrl}" rel="noreferrer">${domain}</a> | `
            : ""
        }
        <a href="${hnUrl}" rel="noreferrer"
          >${descendants} comments on HN<span class="external-mark" aria-hidden="true"
            >&nbsp;↗</span
          ></a
        >
      </p>
    </header>
    ${
      isStoryPage
        ? ""
        : html`<p class="muted">
            <a href="/item?id=${options.storyId}">View full thread</a> ·
            <a href="${hnUrl}" rel="noreferrer">View on Hacker News</a>
          </p>`
    }
    <section
      class="comments-section"
      id="comments"
      tabindex="-1"
      ${
        isStoryPage
          ? html`data-story-id="${options.storyId}" data-descendants="${descendants}"
            data-last-comment-id="${options.lastCommentId ?? 0}"
            data-last-comment-created-at="${options.lastCommentCreatedAt ?? 0}"
            data-comments-etag="${options.liveEtag ?? ""}"`
          : ""
      }
    >
      <h2>${commentsHeading} (${options.comments.total})</h2>
      <div id="live-comments" class="live-comments" hidden></div>
      ${
        options.comments.total > 0
          ? html`<ol class="comment-list">
              ${raw(
                options.comments.nodes.map((node) => renderComment(node, options.storyId)).join("")
              )}
            </ol>`
          : html`<p class="notice">
              No comments loaded here yet.
              <a href="${hnUrl}" rel="noreferrer">Read on Hacker News ↗</a>
            </p>`
      }
      ${
        options.comments.truncated
          ? html`<p class="notice">
              This thread is too large to render fully here.
              <a href="${hnUrl}" rel="noreferrer">Continue on Hacker News ↗</a>.
            </p>`
          : ""
      }
      ${
        notIndexed > 0
          ? html`<p class="muted">
              ${notIndexed} ${notIndexed === 1 ? "comment is" : "comments are"} not loaded here.
              <a href="${hnUrl}" rel="noreferrer">Read them on Hacker News ↗</a>.
            </p>`
          : ""
      }
    </section>
  </article>`.toString();

  return documentShell({
    title: `${title} | ${SITE_NAME}`,
    body,
    currentPath: options.currentPath,
    canonicalPath: `/item?id=${options.id}`,
    noindex: true
  });
}

export function renderItemUnavailablePage(id: number): string {
  const body = html`<section class="page-heading">
      <h1>Thread too large</h1>
      <p class="muted">This thread exceeds the size limit for the prototype renderer.</p>
    </section>
    <p>
      <a href="${HN_ORIGIN}/item?id=${id}" rel="noreferrer">Open on Hacker News</a>
    </p>
    <p><a href="/">Back to Top stories</a></p>`.toString();

  return documentShell({
    title: `Thread ${id} | ${SITE_NAME}`,
    body,
    currentPath: "/item",
    noindex: true
  });
}

export interface WaitlistPageOptions {
  currentPath?: string;
  status?: string;
  error?: string;
  deleteCode?: string;
}

export function renderWaitlistPage(options: WaitlistPageOptions = {}): string {
  const currentPath = options.currentPath ?? "/waitlist";
  const message =
    options.status === "ok"
      ? "You're on the list."
      : options.status === "removed"
        ? "That email was removed."
        : options.error === "invalid"
          ? "Enter a valid email address."
          : "";
  const messageClass =
    options.status === "ok" ? "status-success" : options.error === "invalid" ? "status-error" : "";

  const body = html`<section class="page-heading">
      <h1>Join the waitlist</h1>
      <p class="muted">
        Get an email when Hack and Chat opens publicly. The reply inbox is available now.
      </p>
    </section>
    <form id="waitlist-form" class="waitlist-form" method="post" action="/waitlist">
      <label for="waitlist-email">Email</label>
      <input
        id="waitlist-email"
        name="email"
        type="email"
        autocomplete="email"
        placeholder="you@example.com"
        maxlength="254"
        required
      />
      <button type="submit">Join the waitlist</button>
    </form>
    ${
      options.deleteCode
        ? html`<p class="notice">
            Save this deletion code; it removes the email even if this browser is cleared:
            <code>${options.deleteCode}</code>
          </p>`
        : ""
    }
    <details class="waitlist-manage">
      <summary>Already joined? Manage your entry</summary>
      <form id="waitlist-delete" class="waitlist-form" method="post" action="/waitlist/delete">
        <label for="waitlist-remove-email">Email</label>
        <input id="waitlist-remove-email" name="email" type="email" autocomplete="email" required />
        <label for="waitlist-delete-code">Deletion code (optional)</label>
        <input id="waitlist-delete-code" name="code" />
        <p class="field-help">Leave the code blank to remove the entry linked to this browser.</p>
        <button type="submit" class="secondary">Remove my entry</button>
      </form>
    </details>
    <p id="waitlist-status" class="muted ${messageClass}" role="status" aria-live="polite">
      ${message}
    </p>
    <p class="muted">
      We only use this address for launch updates. No third-party analytics or advertising.
    </p>`.toString();

  return documentShell({
    title: `Waitlist | ${SITE_NAME}`,
    body,
    currentPath,
    canonicalPath: "/waitlist"
  });
}

export function renderNotificationsPage(currentPath = "/notifications"): string {
  const body = html`<section class="page-heading">
      <h1>Inbox</h1>
      <p class="muted">
        Replies to your Hacker News comments will appear here. This feature is coming soon.
      </p>
    </section>
    <p class="notice">
      We are building a no-login reply inbox and optional phone notifications.
      <a href="/claim">Verify your Hacker News username</a> to use the inbox.
    </p>
    <p class="muted">
      For now, you can read threads and reply directly on
      <a href="${HN_ORIGIN}" rel="noreferrer">Hacker News</a>.
    </p>`.toString();

  return documentShell({
    title: `Inbox | ${SITE_NAME}`,
    body,
    currentPath,
    noindex: true
  });
}

export function renderNotImplementedPage(title: string, detail: string, currentPath = ""): string {
  const body = html`<section class="page-heading">
    <h1>${title}</h1>
    <p class="muted">${detail}</p>
  </section>`.toString();

  return documentShell({
    title: `${title} | ${SITE_NAME}`,
    body,
    currentPath,
    noindex: true
  });
}

export function renderNotFoundPage(currentPath = ""): string {
  const body = html`<section class="page-heading">
      <h1>Not found</h1>
      <p class="muted">That page does not exist.</p>
    </section>
    <p><a href="/">Back to Top stories</a></p>`.toString();

  return documentShell({
    title: `Not found | ${SITE_NAME}`,
    body,
    currentPath,
    noindex: true
  });
}

export function renderRateLimitedPage(retryAfter: number): string {
  const body = html`<section class="page-heading">
      <h1>Slow down</h1>
      <p class="muted">Too many requests. Try again in ${retryAfter} seconds.</p>
    </section>
    <p><a href="/">Back to Top stories</a></p>`.toString();

  return documentShell({
    title: `Rate limited | ${SITE_NAME}`,
    body,
    noindex: true
  });
}

export function renderErrorPage(): string {
  const body = html`<section class="page-heading">
      <h1>Something went wrong</h1>
      <p class="muted">The page could not be rendered. Try again in a moment.</p>
    </section>
    <p><a href="/">Back to Top stories</a></p>`.toString();

  return documentShell({
    title: `Error | ${SITE_NAME}`,
    body,
    noindex: true
  });
}
