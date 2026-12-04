import { html, raw } from "hono/html";
import { HN_ORIGIN, SAVED } from "../shared/config";
import { webApplicationJsonLd, websiteJsonLd } from "../shared/seo";
import {
  absoluteUrl,
  DEFAULT_OG_IMAGE,
  OG_IMAGE_ALT,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  SITE_DESCRIPTION,
  SITE_NAME
} from "../shared/site";
import { compactRelativeTime, relativeTime } from "../shared/time";
import { RENDER_VERSION } from "../shared/version";
import { PAGE_SIZE } from "../shared/lists";
import type { ListName, ListSnapshot, StorySummary } from "../shared/lists";
import type { TopicBadge } from "../shared/topics";
import type { AlgoliaItem, HnItem } from "../shared/hn";
import type { CommentNode, CommentTree } from "./comments";

interface DocumentOptions {
  title: string;
  description?: string;
  ogTitle?: string;
  body: string;
  currentPath?: string;
  canonicalPath?: string;
  noindex?: boolean;
  homeIntro?: boolean;
  topicsEnabled?: boolean;
  siteOrigin?: string;
  ogType?: "website" | "article";
  jsonLd?: Record<string, unknown>;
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
  const description = options.description ?? SITE_DESCRIPTION;
  const currentPath = options.currentPath ?? "";
  const canonicalPath = options.canonicalPath;
  const canonicalUrl =
    canonicalPath && options.siteOrigin
      ? absoluteUrl(options.siteOrigin, canonicalPath)
      : canonicalPath;
  const ogImage = options.siteOrigin
    ? absoluteUrl(options.siteOrigin, DEFAULT_OG_IMAGE)
    : undefined;
  const ogType = options.ogType ?? "website";
  const ogTitle = options.ogTitle ?? options.title;

  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${options.title}</title>
        <meta name="description" content="${description}" />
        ${options.noindex ? raw('<meta name="robots" content="noindex, nofollow" />') : ""}
        <meta property="og:site_name" content="${SITE_NAME}" />
        <meta property="og:title" content="${ogTitle}" />
        <meta property="og:description" content="${description}" />
        <meta property="og:type" content="${ogType}" />
        <meta property="og:locale" content="en_US" />
        <meta name="twitter:card" content="summary_large_image" />
        ${
          ogImage
            ? html`<meta property="og:image" content="${ogImage}" />
                <meta property="og:image:width" content="${OG_IMAGE_WIDTH}" />
                <meta property="og:image:height" content="${OG_IMAGE_HEIGHT}" />
                <meta property="og:image:alt" content="${OG_IMAGE_ALT}" />
                <meta name="twitter:image" content="${ogImage}" />`
            : ""
        }
        ${canonicalUrl ? html`<link rel="canonical" href="${canonicalUrl}" /><meta property="og:url" content="${canonicalUrl}" />` : ""}
        ${
          options.jsonLd
            ? raw(
                `<script type="application/ld+json">${JSON.stringify(options.jsonLd).replace(/</g, "\\u003c")}</script>`
              )
            : ""
        }
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="icon" href="/favicon.ico" sizes="any" />
        <link rel="icon" sizes="192x192" href="/icon-192.png" type="image/png" />
        <link rel="icon" sizes="32x32" href="/favicon-32.png" type="image/png" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <script src="/theme-init.js?v=${RENDER_VERSION}"></script>
        <script src="/reading-init.js?v=${RENDER_VERSION}"></script>
        <script src="/site-notice-init.js?v=${RENDER_VERSION}"></script>
        ${
          options.homeIntro
            ? raw(`<script src="/home-intro-init.js?v=${RENDER_VERSION}"></script>`)
            : ""
        }
        <link rel="stylesheet" href="/styles.css?v=${RENDER_VERSION}" />
        <meta id="theme-color" name="theme-color" content="#2dd4bf" />
      </head>
      <body>
        <a class="skip-link" href="#main">Skip to content</a>
        <header class="site-header">
          <a class="brand" href="/">${SITE_NAME}</a>
          <nav aria-label="Primary">
            ${raw(navLink("/news", "Top", currentPath))}
            ${raw(navLink("/newest", "Newest", currentPath))}
            ${raw(navLink("/ask", "Ask", currentPath))}
            ${raw(navLink("/show", "Show", currentPath))}
            ${options.topicsEnabled ? raw(navLink("/topics", "Topics", currentPath)) : ""}
            ${raw(navLink("/notifications", "Inbox", currentPath, false, true))}
            <a
              id="settings-link"
              href="/settings"
              ${currentPath === "/settings" ? raw('aria-current="page"') : ""}
              hidden
              >Settings</a
            >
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
            <a
              class="github-link"
              href="https://github.com/engineeringstuff/hackernewschat"
              rel="noreferrer"
              aria-label="Source on GitHub"
              title="Source on GitHub"
            >
              <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                <path
                  d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
                />
              </svg>
            </a>
          </div>
        </header>
        <div class="site-notice" data-site-notice>
          <span
            >Unofficial Hacker News companion — get notified on comment replies,
            <a href="/about">and more</a>.</span
          >
          <button
            type="button"
            class="site-notice-dismiss"
            data-dismiss-site-notice
            aria-label="Dismiss site notice"
            title="Dismiss"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <div id="ios-install" class="install-note muted" hidden>
          <p>
            To get push notifications on iPhone or iPad, add Hack and Chat to your Home Screen: tap
            Share → Add to Home Screen, then open the installed app and enable push in Settings.
          </p>
          <button
            type="button"
            class="install-note-dismiss"
            data-dismiss-ios-install
            aria-label="Dismiss install hint"
            title="Dismiss"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <p id="desktop-install" class="install-note muted" hidden></p>
        <main id="main" tabindex="-1">${raw(options.body)}</main>
        <div id="live-region" class="sr-only" aria-live="polite" aria-atomic="true"></div>
        <footer class="site-footer">
          <p>Unofficial Hacker News companion. Not affiliated with Y Combinator.</p>
          <p><a href="${HN_ORIGIN}" rel="noreferrer">Hacker News</a></p>
          <nav class="footer-links" aria-label="Site links">
            <a href="/claim">Link username</a>
            <a href="/about">About</a>
            <a href="/recover">Recover access</a>
            <a href="/settings">Settings</a>
            <a href="/privacy">Privacy</a>
            <a href="/terms">Terms</a>
            <a href="/security">Security</a>
            <a href="/dmca">DMCA</a>
          </nav>
          <p class="maker-credit">
            <a href="https://ma.tthewjohnson.com" rel="noreferrer">
              <img
                src="/headshot1.png"
                alt=""
                width="32"
                height="32"
                loading="lazy"
                decoding="async"
              />
              Made by Ma.tthewJohnson.com
            </a>
          </p>
        </footer>
        <script src="/app.js?v=${RENDER_VERSION}" defer></script>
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

function topicBadgeLink(badge: TopicBadge): string {
  const match = badge.score !== undefined ? `${Math.round(badge.score * 100)}% match` : "";
  const label = match
    ? `Hack and Chat topic: ${badge.label} (${match})`
    : `Hack and Chat topic: ${badge.label}`;
  return html`<a
    class="topic-badge"
    href="/topic/${badge.id}"
    title="${label}"
    aria-label="${label}"
    >${badge.label}</a
  >`.toString();
}

function storyRow(item: StorySummary, rank: number, badges?: readonly TopicBadge[]): string {
  const { href, external } = storyHref(item);
  const points = item.score ?? 0;
  const comments = item.descendants ?? 0;
  const author = item.by ?? "unknown";
  const age = item.time ? relativeTime(item.time) : "";
  const commentsLabel = comments > 0 ? `${comments} comments` : "discuss";
  const badgeHtml = badges?.length
    ? `<span class="topic-badges" aria-label="Topics">${badges.map(topicBadgeLink).join("")}</span>`
    : "";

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
      ${raw(badgeHtml)}
      <p class="meta">
        ${points} ${points === 1 ? "point" : "points"} by ${author}${age ? ` ${age}` : ""} |
        <a
          href="${HN_ORIGIN}/vote?id=${item.id}&how=up&goto=${encodeURIComponent(
            `item?id=${item.id}`
          )}"
          rel="noreferrer"
          >vote on HN<span class="external-mark" aria-hidden="true">&nbsp;↗</span
          ><span class="sr-only"> (opens Hacker News)</span></a
        >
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
  name: ListName;
  page: number;
  snapshot: ListSnapshot | null;
  currentPath: string;
  siteOrigin: string;
  topicsEnabled?: boolean;
  topicLabels?: ReadonlyMap<number, readonly TopicBadge[]>;
}

interface ListPageMeta {
  heading: string;
  paginationBase: string;
  canonical: string;
  description: string;
}

const LIST_PAGE_META: Record<ListName, ListPageMeta> = {
  topstories: {
    heading: "Top stories",
    paginationBase: "/news",
    canonical: "/",
    description:
      "Top Hacker News stories with live, collapsible comment threads and reply notifications. Open discussions on Hack and Chat without an HN login."
  },
  newest: {
    heading: "Newest stories",
    paginationBase: "/newest",
    canonical: "/newest",
    description:
      "The newest Hacker News stories with live comment threads and reply notifications. Open discussions on Hack and Chat without an HN login."
  },
  askstories: {
    heading: "Ask HN",
    paginationBase: "/ask",
    canonical: "/ask",
    description:
      "Ask HN stories with live comment threads and reply notifications. Open discussions on Hack and Chat without an HN login."
  },
  showstories: {
    heading: "Show HN",
    paginationBase: "/show",
    canonical: "/show",
    description:
      "Show HN stories with live comment threads and reply notifications. Open discussions on Hack and Chat without an HN login."
  }
};

function listPageMeta(name: ListName): ListPageMeta {
  return LIST_PAGE_META[name];
}

export function renderAboutPage(siteOrigin: string, topicsEnabled = false): string {
  const body = html`<div class="about-page">
    <section class="page-heading">
      <p class="eyebrow">About</p>
      <h1>Hacker News, with notifications.</h1>
      <p class="muted">
        A free, unofficial Hacker News companion. Link your public HN username to get replies and
        watched-thread updates in one inbox, plus optional push.
      </p>
    </section>
    <p class="about-actions">
      <a class="button-link" href="/claim">Link your username</a>
      <a class="button-link secondary" href="/notifications">Open inbox</a>
    </p>
    <section class="about-features">
      <h2>What you get</h2>
      <ul class="about-benefits">
        <li>
          <strong>Reply inbox</strong>
          <span>HN replies in one private place.</span>
        </li>
        ${
          topicsEnabled
            ? html`<li>
                <strong>Topic follows</strong>
                <span>One digest when a page-1 story matches.</span>
              </li>`
            : ""
        }
        <li>
          <strong>Story watches</strong>
          <span>Batched updates for up to 10 stories at a time.</span>
        </li>
        <li>
          <strong>Web push</strong>
          <span>Desktop and installed mobile apps.</span>
        </li>
        <li>
          <strong>Live threads</strong>
          <span>Collapsible comments, new highlights.</span>
        </li>
        <li>
          <strong>Share &amp; mute</strong>
          <span>Share links; mute authors privately.</span>
        </li>
        <li>
          <strong>No password</strong>
          <span>Verify with your HN profile.</span>
        </li>
      </ul>
      ${
        topicsEnabled
          ? html`<p class="muted about-topic-note">
              Topics are matched from page-1 story titles; they are not an HN feature.
            </p>`
          : ""
      }
    </section>
    <div class="about-sections">
      <section>
        <h2>How linking works</h2>
        <ol class="about-steps">
          <li>Enter your public HN username.</li>
          <li>Paste the short code into your HN profile’s “about” field.</li>
          <li>Remove it once verified.</li>
        </ol>
        <p>No password. No posting, voting, or submitting. Replies and voting stay on HN.</p>
      </section>
      <section>
        <h2>Under the hood</h2>
        <p>Cloudflare Workers, D1, R2, and a Durable Object. No ads or third-party analytics.</p>
        <p class="about-links">
          Push requires browser permission; iOS/iPadOS requires installing the PWA.
          <a href="/privacy">Privacy</a> ·
          <a href="https://github.com/engineeringstuff/hackernewschat" rel="noreferrer"
            >MIT-licensed source</a
          >.
        </p>
      </section>
    </div>
  </div>`.toString();

  return documentShell({
    title: `About | ${SITE_NAME}`,
    description:
      "How Hack and Chat links your public Hacker News username without a password, and sends reply, watch, and push notifications.",
    body,
    currentPath: "/about",
    canonicalPath: "/about",
    siteOrigin,
    topicsEnabled,
    jsonLd: webApplicationJsonLd(siteOrigin)
  });
}

export function renderListPage(options: ListPageOptions): string {
  const meta = listPageMeta(options.name);
  const heading = meta.heading;
  const paginationBase = meta.paginationBase;
  const isHome = options.currentPath === "/" && options.page === 1;
  const title = isHome ? "Hacker News replies by Web Push" : `${heading} | ${SITE_NAME}`;
  const description = isHome ? SITE_DESCRIPTION : meta.description;
  const canonicalPath = options.page === 1 ? meta.canonical : `${paginationBase}?p=${options.page}`;
  const start = (options.page - 1) * PAGE_SIZE;
  const items = options.snapshot?.items.slice(start, start + PAGE_SIZE) ?? [];
  const totalPages = options.snapshot
    ? Math.max(1, Math.ceil(options.snapshot.items.length / PAGE_SIZE))
    : 1;

  const rows = items
    .map((item, index) => storyRow(item, start + index + 1, options.topicLabels?.get(item.id)))
    .join("");
  const showIntro = isHome;

  const body = html`<div class="list-page">
    <h1 class="sr-only">${heading}</h1>
    ${
      showIntro
        ? html`<aside class="home-intro" aria-labelledby="home-intro-title">
            <div class="home-intro-top">
              <div>
                <h2 id="home-intro-title">Your HN replies, without a password.</h2>
              </div>
              <button
                type="button"
                class="home-intro-dismiss"
                data-dismiss-home-intro
                aria-label="Dismiss introduction"
                title="Dismiss"
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
            <ul class="home-intro-benefits">
              <li>
                <strong>Private inbox</strong>
                <span>Replies and watched stories in one place.</span>
              </li>
              <li>
                <strong>Optional push</strong>
                <span>Desktop and installed mobile apps.</span>
              </li>
              <li>
                <strong>Story watches</strong>
                <span>Digests for up to 10 stories at a time.</span>
              </li>
              <li>
                <strong>Live threads</strong>
                <span>Collapsible comments, new highlights.</span>
              </li>
            </ul>
            <p class="home-intro-note">
              No password, ads, or third-party analytics — replies and votes stay on HN.
            </p>
            <p class="home-intro-actions">
              <a class="button-link" href="/claim">Link your username</a>
              <a class="button-link secondary" href="/about">How it works</a>
            </p>
            <p class="home-intro-already">
              <a href="/notifications">Already linked? Open your inbox</a>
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
    title,
    description,
    body,
    currentPath: options.currentPath,
    canonicalPath,
    homeIntro: showIntro,
    topicsEnabled: options.topicsEnabled,
    siteOrigin: options.siteOrigin,
    jsonLd: isHome ? websiteJsonLd(options.siteOrigin) : undefined
  });
}

export interface TopicsIndexPageOptions {
  topics: readonly { id: string; label: string }[];
  counts?: ReadonlyMap<string, number>;
  siteOrigin: string;
  currentPath?: string;
}

export function renderTopicsIndexPage(options: TopicsIndexPageOptions): string {
  const items = options.topics
    .map((topic) => {
      const count = options.counts?.get(topic.id) ?? 0;
      return html`<li>
        <a class="topic-index-link" href="/topic/${topic.id}">
          <span>${topic.label}</span>
          <span class="muted">${count} page-1 ${count === 1 ? "story" : "stories"}</span>
        </a>
      </li>`.toString();
    })
    .join("");

  const body = html`<div class="topic-page">
    <section class="page-heading">
      <p class="eyebrow">Topics <span class="beta-badge">Beta</span></p>
      <h1>Browse by topic</h1>
      <p class="muted">
        Topics are a Hack and Chat filter matched from page-1 story titles. They are not an HN
        feature.
      </p>
      <details class="topic-method">
        <summary>How topics work</summary>
        <p>
          An automatic classifier assigns topics from page-1 story titles. Only public story titles
          are sent; comments, usernames, and URLs are not. Matching is imperfect, so topic pages are
          a convenience filter, not an HN feature or a summary.
        </p>
      </details>
    </section>
    ${
      options.topics.length > 0
        ? html`<ul class="topic-index">
            ${raw(items)}
          </ul>`
        : html`<p class="notice">No topics are available yet.</p>`
    }
    <p class="muted"><a href="/news">Back to top stories</a></p>
  </div>`.toString();

  return documentShell({
    title: `Topics | ${SITE_NAME}`,
    description: "Browse Hacker News page-1 stories by topic.",
    body,
    currentPath: options.currentPath ?? "/topics",
    noindex: true,
    topicsEnabled: true,
    siteOrigin: options.siteOrigin
  });
}

export interface TopicPageOptions {
  topic: { id: string; label: string };
  items: readonly StorySummary[];
  topicLabels?: ReadonlyMap<number, readonly TopicBadge[]>;
  ranks?: ReadonlyMap<number, number>;
  siteOrigin: string;
  currentPath?: string;
}

export function renderTopicPage(options: TopicPageOptions): string {
  const rows = options.items
    .map((item, index) =>
      storyRow(item, options.ranks?.get(item.id) ?? index + 1, options.topicLabels?.get(item.id))
    )
    .join("");

  const body = html`<div class="topic-page">
    <p class="breadcrumb"><a href="/topics">← All topics</a> · <a href="/news">Top stories</a></p>
    <section class="page-heading">
      <p class="eyebrow">Topic <span class="beta-badge">Beta</span></p>
      <div class="topic-heading-row">
        <h1>${options.topic.label}</h1>
        <button
          type="button"
          id="topic-follow"
          class="text-button"
          data-topic-id="${options.topic.id}"
          data-topic-label="${options.topic.label}"
          aria-label="Follow ${options.topic.label} topic"
          aria-pressed="false"
          hidden
        >
          Follow
        </button>
      </div>
      <p class="muted">Page-1 stories matched to ${options.topic.label} by Hack and Chat.</p>
      <p
        id="topic-follow-status"
        class="muted topic-follow-status"
        role="status"
        aria-live="polite"
      ></p>
    </section>
    ${
      options.items.length > 0
        ? html`<ol class="story-list">
            ${raw(rows)}
          </ol>`
        : html`<p class="notice">No page-1 stories match this topic right now.</p>`
    }
    <dialog
      id="topic-follow-dialog"
      class="confirm-dialog topic-follow-dialog"
      aria-labelledby="topic-follow-dialog-title"
      aria-describedby="topic-follow-dialog-description"
    >
      <div class="home-intro-top">
        <div>
          <h2 id="topic-follow-dialog-title">Follow ${options.topic.label}</h2>
        </div>
        <button
          type="button"
          class="home-intro-dismiss"
          data-close-dialog
          aria-label="Close"
          title="Close"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <p id="topic-follow-dialog-description" class="topic-follow-dialog-lede">
        Link a username to follow ${options.topic.label} and get a single digest when matching
        stories hit page 1.
      </p>
      <ul class="home-intro-benefits">
        <li>
          <strong>Topic digest</strong>
          <span>Batched, not one push per story.</span>
        </li>
        <li>
          <strong>Private inbox</strong>
          <span>Replies and watched stories in one place.</span>
        </li>
        <li>
          <strong>Optional push</strong>
          <span>Desktop and installed mobile apps.</span>
        </li>
        <li>
          <strong>Story watches</strong>
          <span>Digests for up to 10 stories at a time.</span>
        </li>
      </ul>
      <p class="home-intro-note">
        No password, ads, or third-party analytics — replies and votes stay on HN.
      </p>
      <p class="home-intro-actions">
        <a class="button-link" href="/claim">Link your username</a>
        <a class="button-link secondary" href="/about">How it works</a>
      </p>
    </dialog>
  </div>`.toString();

  return documentShell({
    title: `${options.topic.label} | ${SITE_NAME}`,
    description: `Hacker News page-1 stories matched to ${options.topic.label}.`,
    body,
    currentPath: options.currentPath ?? `/topic/${options.topic.id}`,
    noindex: true,
    topicsEnabled: true,
    siteOrigin: options.siteOrigin
  });
}

function renderComment(node: CommentNode, storyId: number, depth = 0): string {
  const author = node.author
    ? html`<a href="${HN_ORIGIN}/user?id=${encodeURIComponent(node.author)}" rel="noreferrer"
        >${node.author}</a
      >`
    : html`<span class="muted">unknown</span>`;
  const body = node.deleted ? html`<p class="muted">[deleted]</p>` : raw(node.text);
  const firstChild = node.children[0];
  const showToggle = depth === 0;
  const replies =
    node.children.length === 0 || !firstChild
      ? ""
      : depth >= 5
        ? html`<p class="comment-continue">
            <a href="/item?id=${firstChild.id}"
              >Continue this thread (${node.children.length} replies) →</a
            >
          </p>`
        : html`<details class="comment-replies" data-comment-id="${node.id}" open>
            <summary>Replies (${node.children.length})</summary>
            <ol class="comment-list">
              ${raw(
                node.children.map((child) => renderComment(child, storyId, depth + 1)).join("")
              )}
            </ol>
          </details>`;

  return html`<li class="comment" id="comment-${node.id}">
    <div class="comment-meta">
      <span class="comment-meta-main">
        ${
          showToggle
            ? html`<button
                type="button"
                class="comment-toggle"
                data-comment-id="${node.id}"
                data-author="${node.author ?? "unknown"}"
                aria-expanded="true"
                aria-controls="comment-body-${node.id}"
                aria-label="Collapse comment by ${node.author ?? "unknown"}"
                title="Collapse comment"
                data-collapse-pending
              >
                [−]
              </button>`
            : ""
        }
        ${author}
        <a href="/item?id=${node.id}" aria-label="${relativeTime(node.createdAt)}"
          ><time datetime="${new Date(node.createdAt * 1000).toISOString()}"
            >${compactRelativeTime(node.createdAt)}</time
          ></a
        >
      </span>
      <span class="comment-actions">
        <a href="/reply?id=${node.id}" rel="noreferrer"
          >reply<span class="external-mark" aria-hidden="true">&nbsp;↗</span
          ><span class="sr-only"> on Hacker News</span></a
        >
        <a
          href="${HN_ORIGIN}/vote?id=${node.id}&how=up&goto=${encodeURIComponent(
            `item?id=${storyId}`
          )}#${node.id}"
          rel="noreferrer"
          >vote<span class="external-mark" aria-hidden="true">&nbsp;↗</span
          ><span class="sr-only"> on Hacker News</span></a
        >
        <button
          type="button"
          class="share-button"
          data-share-path="/item?id=${node.id}#comment-${node.id}"
          aria-label="Share comment by ${node.author ?? "unknown"}"
          hidden
        >
          Share
        </button>
      </span>
    </div>
    <div id="comment-body-${node.id}" class="comment-body">
      <div class="comment-text">${body}</div>
      ${replies}
    </div>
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
  siteOrigin: string;
  topicsEnabled?: boolean;
  topicLabels?: readonly TopicBadge[];
}

export function renderItemPage(options: ItemPageOptions): string {
  const title = options.story?.title ?? options.tree.title ?? `Thread ${options.id}`;
  const author = options.story?.by ?? options.tree.author ?? "unknown";
  const points = options.story?.score ?? options.tree.points ?? 0;
  const descendants = options.story?.descendants ?? options.comments.total;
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
    <p class="breadcrumb">
      <a href="/">← Top stories</a>
      <button
        type="button"
        id="reading-toggle"
        class="text-button"
        aria-pressed="false"
        aria-keyshortcuts="r"
        title="Toggle reading mode (r)"
      >
        Reading mode
      </button>
      ${
        isStoryPage
          ? html`<button
                type="button"
                id="watch-toggle"
                class="text-button"
                data-story-id="${options.storyId}"
                aria-pressed="false"
                hidden
              >
                Watch thread
              </button>
              <button
                type="button"
                id="save-toggle"
                class="text-button"
                data-story-id="${options.storyId}"
                aria-pressed="false"
                hidden
              >
                Save for later
              </button>
              <span
                id="watch-status"
                class="watch-status muted"
                role="status"
                aria-live="polite"
              ></span>`
          : ""
      }
    </p>
    <header class="page-heading">
      <h1>${titleLink}</h1>
      ${
        options.topicLabels && options.topicLabels.length > 0
          ? html`<div class="topic-badges" aria-label="Topics">
              ${raw(options.topicLabels.map(topicBadgeLink).join(""))}
            </div>`
          : ""
      }
      <p class="meta">
        <span
          >${points} ${points === 1 ? "point" : "points"} by ${author}${age ? ` ${age}` : ""}</span
        >
        ${
          domain && externalUrl ? html`<a href="${externalUrl}" rel="noreferrer">${domain}</a>` : ""
        }
        <span class="meta-actions">
          <a href="${hnUrl}" rel="noreferrer"
            >${descendants} comments<span class="external-mark" aria-hidden="true">&nbsp;↗</span
            ><span class="sr-only"> (opens Hacker News)</span></a
          >
          <a
            href="${HN_ORIGIN}/vote?id=${options.storyId}&how=up&goto=${encodeURIComponent(
              `item?id=${options.storyId}`
            )}"
            rel="noreferrer"
            >Vote<span class="external-mark" aria-hidden="true">&nbsp;↗</span
            ><span class="sr-only"> (opens Hacker News)</span></a
          >
          <button
            type="button"
            class="share-button"
            data-share-path="/item?id=${options.storyId}"
            aria-label="Share this story"
            hidden
          >
            Share
          </button>
        </span>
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
    ${
      isStoryPage
        ? html`<dialog
            id="thread-auth-dialog"
            class="confirm-dialog topic-follow-dialog"
            aria-labelledby="thread-auth-dialog-title"
            aria-describedby="thread-auth-dialog-description"
          >
            <div class="home-intro-top">
              <div>
                <h2 id="thread-auth-dialog-title">Link your username</h2>
              </div>
              <button
                type="button"
                class="home-intro-dismiss"
                data-close-dialog
                aria-label="Close"
                title="Close"
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
            <p id="thread-auth-dialog-description" class="topic-follow-dialog-lede">
              Link a username to watch threads and save stories for later.
            </p>
            <ul class="home-intro-benefits">
              <li>
                <strong>Watch threads</strong>
                <span>One batched notification for new comments.</span>
              </li>
              <li>
                <strong>Saved stories</strong>
                <span>Keep up to ${SAVED.maxPerUser} stories for later.</span>
              </li>
              <li>
                <strong>Private inbox</strong>
                <span>Replies and watch updates in one place.</span>
              </li>
              <li>
                <strong>Optional push</strong>
                <span>Desktop and installed mobile apps.</span>
              </li>
            </ul>
            <p class="home-intro-note">
              No password, ads, or third-party analytics — replies and votes stay on HN.
            </p>
            <p class="home-intro-actions">
              <a class="button-link" href="/claim">Link your username</a>
              <a class="button-link secondary" href="/about">How it works</a>
            </p>
          </dialog>`
        : ""
    }
  </article>`.toString();

  const description = `${title} — ${points} point${points === 1 ? "" : "s"}, ${descendants} comment${descendants === 1 ? "" : "s"}, by ${author} on Hacker News.`;

  return documentShell({
    title: `${title} | ${SITE_NAME}`,
    description,
    ogTitle: title,
    body,
    currentPath: options.currentPath,
    canonicalPath: `/item?id=${options.storyId}`,
    noindex: true,
    topicsEnabled: options.topicsEnabled,
    siteOrigin: options.siteOrigin,
    ogType: "article"
  });
}

export function renderItemUnavailablePage(id: number): string {
  const body = html`<section class="page-heading">
      <h1>Thread too large</h1>
      <p class="muted">This thread exceeds the size limit for this renderer.</p>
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
