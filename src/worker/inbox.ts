import { html, raw } from "hono/html";
import { HN_ORIGIN } from "../shared/config";
import { relativeTime } from "../shared/time";
import { truncateText } from "../shared/sanitize";
import type { Env } from "../shared/env";
import { documentShell } from "./render";

const PAGE_SIZE = 30;

export type InboxFilter = "all" | "unread" | "dismissed" | "topics";

export interface NotificationRow {
  id: number;
  comment_id: number;
  story_id: number | null;
  parent_id: number | null;
  author: string;
  story_title: string | null;
  snippet: string | null;
  parent_excerpt: string | null;
  created_at: number;
  read_at: number | null;
  dismissed_at: number | null;
  kind: string;
}

export async function getUnreadCount(env: Env, username: string): Promise<number> {
  if (env.TOPIC_CLASSIFY_ENABLED !== "1") {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM notifications
        WHERE username = ?
          AND read_at IS NULL
          AND dismissed_at IS NULL
          AND deleted_at IS NULL`
    )
      .bind(username)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  const row = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM notifications
         WHERE username = ?
           AND read_at IS NULL
           AND dismissed_at IS NULL
           AND deleted_at IS NULL) AS notifications,
       (SELECT COUNT(*) FROM topic_digests
         WHERE username = ?
           AND read_at IS NULL
           AND dismissed_at IS NULL
           AND deleted_at IS NULL
           AND story_count > 0) AS topics`
  )
    .bind(username, username)
    .first<{ notifications: number; topics: number }>();

  return (row?.notifications ?? 0) + (row?.topics ?? 0);
}

export async function listNotifications(
  env: Env,
  username: string,
  filter: InboxFilter,
  before: number | null = null
): Promise<{ rows: NotificationRow[]; hasMore: boolean; nextBefore: number | null }> {
  const where =
    filter === "unread"
      ? "dismissed_at IS NULL AND deleted_at IS NULL AND read_at IS NULL"
      : filter === "dismissed"
        ? "dismissed_at IS NOT NULL AND deleted_at IS NULL"
        : "dismissed_at IS NULL AND deleted_at IS NULL";
  const cursor = before ? " AND id < ?" : "";
  const binds: (string | number)[] = before ? [username, before] : [username];

  const rows = await env.DB.prepare(
    `SELECT id, comment_id, story_id, parent_id, author, story_title, snippet,
            parent_excerpt, created_at, read_at, dismissed_at, kind
       FROM notifications
      WHERE username = ? AND ${where}${cursor}
      ORDER BY id DESC
      LIMIT ${PAGE_SIZE + 1}`
  )
    .bind(...binds)
    .all<NotificationRow>();

  const results = rows.results ?? [];
  const hasMore = results.length > PAGE_SIZE;
  const pageRows = hasMore ? results.slice(0, PAGE_SIZE) : results;

  return {
    rows: pageRows,
    hasMore,
    nextBefore: pageRows[pageRows.length - 1]?.id ?? null
  };
}

export interface TopicDigestRow {
  id: number;
  username: string;
  window_start: number;
  story_count: number;
  created_at: number;
  read_at: number | null;
  dismissed_at: number | null;
}

export interface TopicDigestItem {
  digest_id: number;
  story_id: number;
  topic_id: string;
  topic_label: string | null;
  score: number;
  story_title: string | null;
  story_url: string | null;
  story_author: string | null;
  rank: number;
}

export async function listTopicDigests(
  env: Env,
  username: string,
  before: number | null = null
): Promise<{
  rows: TopicDigestRow[];
  items: Map<number, TopicDigestItem[]>;
  hasMore: boolean;
  nextBefore: number | null;
}> {
  const cursor = before ? " AND id < ?" : "";
  const binds = before ? [username, before] : [username];
  const rows = await env.DB.prepare(
    `SELECT id, username, window_start, story_count, created_at, read_at, dismissed_at
       FROM topic_digests
      WHERE username = ? AND deleted_at IS NULL AND story_count > 0${cursor}
      ORDER BY id DESC
      LIMIT ${PAGE_SIZE + 1}`
  )
    .bind(...binds)
    .all<TopicDigestRow>();

  const results = rows.results ?? [];
  const hasMore = results.length > PAGE_SIZE;
  const pageRows = hasMore ? results.slice(0, PAGE_SIZE) : results;
  const items = new Map<number, TopicDigestItem[]>();

  if (pageRows.length > 0) {
    const placeholders = pageRows.map(() => "?").join(", ");
    const itemRows = await env.DB.prepare(
      `SELECT digest_id, story_id, topic_id, topic_label, score, story_title, story_url,
              story_author, rank
         FROM topic_digest_items
        WHERE digest_id IN (${placeholders})
        ORDER BY digest_id, rank`
    )
      .bind(...pageRows.map((row) => row.id))
      .all<TopicDigestItem>();

    for (const item of itemRows.results ?? []) {
      const list = items.get(item.digest_id) ?? [];
      list.push(item);
      items.set(item.digest_id, list);
    }
  }

  return {
    rows: pageRows,
    items,
    hasMore,
    nextBefore: pageRows[pageRows.length - 1]?.id ?? null
  };
}

function filterLink(filter: InboxFilter, current: InboxFilter, label: string): string {
  const active = filter === current;
  return html`<a href="/notifications?filter=${filter}" ${active ? raw(' aria-current="page"') : ""}
    >${label}</a
  >`.toString();
}

function notificationRow(row: NotificationRow): string {
  const dismissed = row.dismissed_at !== null;
  const unread = row.read_at === null && !dismissed;
  const watch = row.kind === "watch";
  const thread = row.story_id
    ? `${HN_ORIGIN}/item?id=${row.story_id}${watch ? `#${row.comment_id}` : ""}`
    : `${HN_ORIGIN}/item?id=${row.comment_id}`;

  return html`<li
    class="notification${unread ? " is-unread" : ""}${dismissed ? " is-dismissed" : ""}${
      watch ? " is-watch" : ""
    }"
    data-notification-id="${row.id}"
  >
    <div class="notification-meta">
      <input
        type="checkbox"
        class="notification-select"
        data-notification-id="${row.id}"
        aria-label="Select ${watch ? `watched thread update from ${row.author}` : `reply from ${row.author}`}"
      />
      ${
        watch
          ? html`<strong>Watched thread</strong> · latest from ${row.author}`
          : html`<strong>${row.author}</strong>`
      }
      · ${relativeTime(row.created_at)}
      ${
        unread
          ? html`<span class="unread-dot" aria-hidden="true"></span
              ><span class="sr-only">Unread.</span>`
          : ""
      }
      ${dismissed ? html`<span class="dismissed-badge">Dismissed</span>` : ""}
    </div>
    ${
      row.story_title
        ? html`<a class="notification-story" href="${thread}" rel="noreferrer"
            >${row.story_title}</a
          >`
        : ""
    }
    ${
      row.snippet ? html`<p class="notification-snippet">${truncateText(row.snippet, 240)}</p>` : ""
    }
    ${
      row.parent_excerpt
        ? html`<p class="notification-parent">
            In reply to: ${truncateText(row.parent_excerpt, 160)}
          </p>`
        : ""
    }
    <div class="notification-actions">
      ${
        row.parent_id
          ? html`<a href="${HN_ORIGIN}/item?id=${row.parent_id}" rel="noreferrer"
              >View parent<span class="external-mark" aria-hidden="true">&nbsp;↗</span
              ><span class="sr-only"> (opens Hacker News)</span></a
            >`
          : ""
      }
      <a href="/reply?id=${row.comment_id}" rel="noreferrer"
        >Reply on HN<span class="external-mark" aria-hidden="true">&nbsp;↗</span
        ><span class="sr-only"> (opens Hacker News)</span></a
      >
      <button
        type="button"
        class="text-button"
        data-mute-author="${row.author}"
        aria-label="Mute notifications from ${row.author}"
      >
        Mute author
      </button>
      <button
        type="button"
        class="text-button"
        data-notification-action="read"
        ${dismissed || !unread ? raw(" hidden") : ""}
      >
        Mark read
      </button>
      <button
        type="button"
        class="text-button"
        data-notification-action="dismiss"
        ${dismissed ? raw(" hidden") : ""}
      >
        Dismiss
      </button>
      <button
        type="button"
        class="text-button"
        data-notification-action="restore"
        ${dismissed ? "" : raw(" hidden")}
      >
        Restore
      </button>
    </div>
  </li>`.toString();
}

function safeStoryUrl(value: string | null): string | null {
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

function topicDigestRow(row: TopicDigestRow, items: TopicDigestItem[], csrfToken: string): string {
  const dismissed = row.dismissed_at !== null;
  const unread = row.read_at === null && !dismissed;
  const itemHtml = items
    .map((item) => {
      const safeUrl = safeStoryUrl(item.story_url);
      const href = safeUrl ?? `/item?id=${item.story_id}`;
      const label = item.topic_label || item.topic_id;
      const match = `${Math.round(item.score * 100)}% match`;
      return html`<li>
        <a href="${href}" ${safeUrl ? raw(' rel="noreferrer"') : ""}
          >${item.story_title || `Story ${item.story_id}`}</a
        >
        <a
          class="topic-badge"
          href="/topic/${item.topic_id}"
          title="${label}: ${match}"
          aria-label="${label}: ${match}"
          >${label}</a
        >
      </li>`.toString();
    })
    .join("");
  const digestTopics = new Map<string, string>();
  for (const item of items) {
    digestTopics.set(item.topic_id, item.topic_label || item.topic_id);
  }
  const unsubscribeHtml = [...digestTopics]
    .map(([topicId, label]) =>
      html`<form method="post" action="/notifications/topics/unsubscribe" class="topic-unsubscribe">
        <input type="hidden" name="csrf" value="${csrfToken}" />
        <input type="hidden" name="topic" value="${topicId}" />
        <button type="submit" class="text-button">Unsubscribe from ${label}</button>
      </form>`.toString()
    )
    .join("");

  const action = (name: string, label: string, hidden: boolean) =>
    html`<form method="post" action="/notifications/topics" class="inbox-bulk">
      <input type="hidden" name="csrf" value="${csrfToken}" />
      <input type="hidden" name="id" value="${row.id}" />
      <button
        type="submit"
        name="action"
        value="${name}"
        class="text-button"
        ${hidden ? raw(" hidden") : ""}
      >
        ${label}
      </button>
    </form>`.toString();

  return html`<li
    class="notification${unread ? " is-unread" : ""}${dismissed ? " is-dismissed" : ""}"
    data-topic-digest-id="${row.id}"
  >
    <div class="notification-meta">
      <strong>Topics</strong> · ${row.story_count} ${row.story_count === 1 ? "story" : "stories"} ·
      ${relativeTime(row.created_at)}
      ${
        unread
          ? html`<span class="unread-dot" aria-hidden="true"></span
              ><span class="sr-only">Unread.</span>`
          : ""
      }
      ${dismissed ? html`<span class="dismissed-badge">Dismissed</span>` : ""}
    </div>
    <ul class="topic-digest-items">
      ${raw(itemHtml)}
    </ul>
    <div class="notification-actions">
      ${raw(action("read", "Mark read", !unread))} ${raw(action("dismiss", "Dismiss", dismissed))}
      ${raw(action("restore", "Restore", !dismissed))} ${raw(action("delete", "Delete", false))}
      <a class="text-button" href="/settings#topic-subscriptions">Manage topics</a>
    </div>
    ${
      digestTopics.size > 0
        ? html`<div class="topic-unsubscribe-links">${raw(unsubscribeHtml)}</div>`
        : ""
    }
  </li>`.toString();
}
export interface InboxPageOptions {
  username: string;
  filter: InboxFilter;
  before: number | null;
  rows: NotificationRow[];
  hasMore: boolean;
  nextBefore: number | null;
  unread: number;
  csrfToken: string;
  verified: boolean;
  topicsEnabled?: boolean;
}

export function renderInboxPage(options: InboxPageOptions): string {
  const body = html`<section class="page-heading">
      <p class="eyebrow">Signed in as ${options.username}</p>
      <h1>Inbox</h1>
      <p class="muted">
        <span id="unread-count">${options.unread}</span> unread
        ${options.unread === 1 ? "notification" : "notifications"}.
        ${options.verified ? "Profile verified." : html`<a href="/claim">Verify your profile</a> for push access.`}
      </p>
    </section>
    <nav class="inbox-filters" aria-label="Inbox filters">
      ${raw(filterLink("all", options.filter, "All"))}
      ${raw(filterLink("unread", options.filter, "Unread"))}
      ${raw(filterLink("dismissed", options.filter, "Dismissed"))}
      ${raw(filterLink("topics", options.filter, "Topics"))}
    </nav>
    <div class="inbox-toolbar">
      <form method="post" action="/notifications/read-all" class="inbox-bulk">
        <input type="hidden" name="csrf" value="${options.csrfToken}" />
        <button type="submit">Mark all read</button>
      </form>
      <button type="button" id="bulk-dismiss" class="text-button">Dismiss selected</button>
      <button type="button" id="bulk-undo" class="text-button" hidden>Undo</button>
      <a class="text-button" href="/settings">Settings</a>
      <form method="post" action="/logout" class="inbox-bulk">
        <input type="hidden" name="csrf" value="${options.csrfToken}" />
        <button type="submit" class="text-button">Sign out</button>
      </form>
    </div>
    ${
      options.rows.length > 0
        ? html`<ul class="notification-list">
            ${raw(options.rows.map(notificationRow).join(""))}
          </ul>`
        : html`<p class="notice">
            ${
              options.filter === "dismissed"
                ? "No dismissed notifications."
                : options.filter === "unread"
                  ? "No unread notifications."
                  : "No notifications yet. Replies and watched-thread updates appear here."
            }
          </p>`
    }
    ${
      options.before || options.hasMore
        ? html`<nav class="pagination" aria-label="Pagination">
            ${
              options.before
                ? html`<a href="/notifications?filter=${options.filter}">Newer</a>`
                : html`<span class="pagination-disabled">Newer</span>`
            }
            ${
              options.hasMore && options.nextBefore
                ? html`<a
                    href="/notifications?filter=${options.filter}&before=${options.nextBefore}"
                    >Older</a
                  >`
                : html`<span class="pagination-disabled">Older</span>`
            }
          </nav>`
        : ""
    }`.toString();

  return documentShell({
    title: "Inbox | Hack and Chat",
    body,
    currentPath: "/notifications",
    noindex: true,
    topicsEnabled: options.topicsEnabled
  });
}

export function renderInboxSignedOut(): string {
  const body = html`<section class="page-heading">
      <h1>Inbox</h1>
      <p class="muted">
        Link your Hacker News username to see replies to your comments in one place.
      </p>
    </section>
    <p class="notice">
      <a class="button-link" href="/claim">Link a username</a>
      <a class="button-link secondary" href="/pair">Add an existing device</a>
    </p>
    <p class="muted"><a href="/recover">Lost access to an existing link? Recover access</a>.</p>
    <p class="muted">
      We do not ask for your Hacker News password. Verification is optional for the inbox and uses
      your public profile.
    </p>`.toString();

  return documentShell({
    title: "Inbox | Hack and Chat",
    body,
    currentPath: "/notifications",
    noindex: true
  });
}

export function renderClaimPage(
  options: {
    username?: string;
    verified?: boolean;
    verificationText?: string;
    verificationToken?: string;
    turnstileSiteKey?: string;
  } = {}
): string {
  const signedIn = Boolean(options.username);
  const verifyCard = html`<section class="claim-card claim-verify">
    <h2>Your verification code</h2>
    <p class="muted">
      Paste this code into the “about” field of your Hacker News profile, save it, then confirm.
    </p>
    <div class="verify-code">
      <code>${options.verificationText}</code>
      <button type="button" class="text-button" data-copy="${options.verificationText}">
        Copy code
      </button>
    </div>
    <button
      type="button"
      id="verify-check"
      class="button-link"
      data-token="${options.verificationToken ?? ""}"
    >
      I have added it
    </button>
  </section>`;

  const signedInCard = options.verified
    ? html`<section class="claim-card">
        <h2>Profile verified</h2>
        <p class="muted">Your inbox is ready and push notifications are available.</p>
        <a class="button-link" href="/notifications">Open inbox</a>
      </section>`
    : options.verificationText
      ? verifyCard
      : html`<section class="claim-card">
          <h2>Verify your profile</h2>
          <p class="muted">
            Verification enables push notifications and protects this username from takeover.
          </p>
          <button type="button" id="start-verify" class="text-button">Verify profile</button>
        </section>`;

  const body = html`<div class="claim-page">
    <section class="page-heading">
      <p class="eyebrow" id="claim-eyebrow">${signedIn ? "Account" : "No password required"}</p>
      <h1 id="claim-title">${signedIn ? "Your linked username" : "Link your username"}</h1>
      <p class="muted" id="claim-lede">
        ${
          signedIn
            ? html`Signed in as <strong>${options.username}</strong>.`
            : html`Link your public Hacker News username. No password, and we never post or vote on
              your behalf.`
        }
      </p>
    </section>
    <noscript>
      <p class="notice">JavaScript is required to link and verify a username.</p>
    </noscript>
    ${
      signedIn
        ? html`<p id="backfill-status" class="muted claim-note" role="status" aria-live="polite">
            History is loading…
          </p>`
        : html`<section class="claim-benefits" aria-labelledby="claim-benefits-title">
            <h2 id="claim-benefits-title">What you get</h2>
            <ul class="claim-benefit-grid">
              <li>
                <strong>Reply inbox</strong>
                <span>Replies to your comments in one private place.</span>
              </li>
              <li>
                <strong>Story watches</strong>
                <span>One digest when a watched thread gets new comments.</span>
              </li>
              <li>
                <strong>Optional push</strong>
                <span>Desktop and installed mobile apps.</span>
              </li>
              <li>
                <strong>No ads</strong>
                <span>No third-party analytics.</span>
              </li>
            </ul>
          </section>`
    }
    ${
      signedIn
        ? ""
        : html`<div id="claim-entry" class="claim-entry">
            <form id="claim-form" class="claim-card" method="post" action="/claim">
              <label for="claim-username">Hacker News username</label>
              <input
                id="claim-username"
                name="username"
                autocomplete="username"
                maxlength="32"
                required
              />
              ${
                options.turnstileSiteKey
                  ? html`<div class="turnstile-slot">
                        <div class="cf-turnstile" data-sitekey="${options.turnstileSiteKey}"></div>
                      </div>
                      <script
                        src="https://challenges.cloudflare.com/turnstile/v0/api.js"
                        async
                        defer
                      ></script>`
                  : ""
              }
              <button type="submit" class="button-link">Link username</button>
            </form>
            <p class="claim-help">
              Already linked on another device? <a href="/pair">Add this device</a> · Lost access?
              <a href="/recover">Recover access</a> · <a href="/privacy">Privacy</a>
            </p>
          </div>`
    }
    <div id="claim-result" class="claim-result" role="status" aria-live="polite">
      ${signedIn ? signedInCard : ""}
    </div>
    ${
      signedIn
        ? html`<p class="claim-help">
            Need another device? <a href="/pair">Add a device</a>. To use a different username,
            <a href="/settings#purge-account">delete this account in Settings</a> first. Read the
            <a href="/privacy">privacy policy</a>.
          </p>`
        : ""
    }
  </div>`.toString();

  return documentShell({
    title: "Link username | Hack and Chat",
    body,
    currentPath: "/claim",
    noindex: true
  });
}

export interface TopicDigestPageOptions {
  username: string;
  filter: InboxFilter;
  before: number | null;
  rows: TopicDigestRow[];
  items: Map<number, TopicDigestItem[]>;
  hasMore: boolean;
  nextBefore: number | null;
  unread: number;
  csrfToken: string;
  verified: boolean;
  topicsEnabled?: boolean;
}

export function renderTopicsPage(options: TopicDigestPageOptions): string {
  const body = html`<section class="page-heading">
      <p class="eyebrow">Signed in as ${options.username}</p>
      <h1>Inbox</h1>
      <p class="muted">
        <span id="unread-count">${options.unread}</span> unread
        ${options.unread === 1 ? "item" : "items"}.
        ${options.verified ? "Profile verified." : html`<a href="/claim">Verify your profile</a> for push access.`}
      </p>
    </section>
    <nav class="inbox-filters" aria-label="Inbox filters">
      ${raw(filterLink("all", options.filter, "All"))}
      ${raw(filterLink("unread", options.filter, "Unread"))}
      ${raw(filterLink("dismissed", options.filter, "Dismissed"))}
      ${raw(filterLink("topics", options.filter, "Topics"))}
    </nav>
    <div class="inbox-toolbar">
      <a class="text-button" href="/settings">Settings</a>
      <form method="post" action="/notifications/topics/dismiss-all" class="inbox-bulk">
        <input type="hidden" name="csrf" value="${options.csrfToken}" />
        <button type="submit" class="text-button">Dismiss all</button>
      </form>
      <form method="post" action="/logout" class="inbox-bulk">
        <input type="hidden" name="csrf" value="${options.csrfToken}" />
        <button type="submit" class="text-button">Sign out</button>
      </form>
    </div>
    ${
      options.rows.length > 0
        ? html`<ul class="notification-list">
            ${raw(
              options.rows
                .map((row) =>
                  topicDigestRow(row, options.items.get(row.id) ?? [], options.csrfToken)
                )
                .join("")
            )}
          </ul>`
        : html`<p class="notice">
            No topic digests yet. Subscribe to topics in
            <a href="/settings#topic-subscriptions">Settings</a>.
          </p>`
    }
    ${
      options.before || options.hasMore
        ? html`<nav class="pagination" aria-label="Pagination">
            ${
              options.before
                ? html`<a href="/notifications?filter=topics">Newer</a>`
                : html`<span class="pagination-disabled">Newer</span>`
            }
            ${
              options.hasMore && options.nextBefore
                ? html`<a href="/notifications?filter=topics&before=${options.nextBefore}"
                    >Older</a
                  >`
                : html`<span class="pagination-disabled">Older</span>`
            }
          </nav>`
        : ""
    }`.toString();

  return documentShell({
    title: "Topics inbox | Hack and Chat",
    body,
    currentPath: "/notifications",
    noindex: true,
    topicsEnabled: options.topicsEnabled
  });
}

export function renderPairPage(
  options: { username?: string; turnstileSiteKey?: string } = {}
): string {
  const body = html`<section class="page-heading">
      <p class="eyebrow">Account</p>
      <h1>Add a device</h1>
      <p class="muted">
        Adding a device signs this browser in to an existing linked username without sharing a
        password.
      </p>
    </section>
    ${
      options.username
        ? html`<p class="muted">Signed in as <strong>${options.username}</strong>.</p>
            <section class="page-section">
              <h2>Create a code on this device</h2>
              <p class="muted">
                Generate a code, then enter it with the Device ID on the device you want to add.
                Codes expire after 5 minutes.
              </p>
              <form id="pair-mint" class="stack-form" method="post" action="/pair">
                <button type="submit">Create a 6-digit device code</button>
              </form>
              <p id="pair-code" class="pair-code" role="status" aria-live="polite"></p>
              <button type="button" id="copy-pair" class="text-button" hidden>
                Copy code + device ID
              </button>
              <div id="pair-qr" class="pair-qr" hidden></div>
            </section>`
        : ""
    }
    <noscript>
      <p class="notice">JavaScript is required to add a device.</p>
    </noscript>
    ${
      options.turnstileSiteKey
        ? html`<div class="cf-turnstile" data-sitekey="${options.turnstileSiteKey}"></div>
            <script
              src="https://challenges.cloudflare.com/turnstile/v0/api.js"
              async
              defer
            ></script>`
        : ""
    }
    <section class="page-section">
      <h2>Enter a code on the new device</h2>
      <p class="muted">
        Open this page on the device you want to add, then enter the code and Device ID shown on
        your existing device.
      </p>
      <form id="pair-redeem" class="stack-form" method="post" action="/pair">
        <label for="pair-username">Hacker News username</label>
        <input id="pair-username" name="username" autocomplete="username" maxlength="32" required />
        <label for="pair-code-input">Device code</label>
        <input
          id="pair-code-input"
          name="code"
          inputmode="numeric"
          pattern="[0-9]{6}"
          maxlength="6"
          required
        />
        <label for="pair-id-input">Device ID</label>
        <input
          id="pair-id-input"
          name="pair_id"
          aria-describedby="pair-id-help"
          maxlength="64"
          required
        />
        <p id="pair-id-help" class="field-help">
          The Device ID is the second value shown with the code.
        </p>
        <button type="submit">Add this device</button>
      </form>
      <p id="pair-result" class="claim-result" role="status" aria-live="polite"></p>
    </section>`.toString();

  return documentShell({
    title: "Add a device | Hack and Chat",
    body,
    currentPath: "/pair",
    noindex: true
  });
}

export function renderRecoverPage(options: { turnstileSiteKey?: string } = {}): string {
  const body = html`<section class="page-heading">
      <p class="eyebrow">Profile proof</p>
      <h1>Recover access</h1>
      <p class="muted">
        If you linked a username but lost this browser’s cookie, prove ownership through your public
        Hacker News profile. Unverified links recover immediately; verified links require a 24-hour
        cooldown before the new session is issued.
      </p>
    </section>
    <noscript>
      <p class="notice">JavaScript is required to recover access.</p>
    </noscript>
    ${
      options.turnstileSiteKey
        ? html`<div class="cf-turnstile" data-sitekey="${options.turnstileSiteKey}"></div>
            <script
              src="https://challenges.cloudflare.com/turnstile/v0/api.js"
              async
              defer
            ></script>`
        : ""
    }
    <form id="recover-form" class="stack-form" method="post" action="/recover">
      <label for="recover-username">Hacker News username</label>
      <input
        id="recover-username"
        name="username"
        autocomplete="username"
        maxlength="32"
        required
      />
      <button type="submit">Start recovery</button>
    </form>
    <div id="recover-result" class="claim-result" role="status" aria-live="polite"></div>
    <details class="recover-resume">
      <summary>Resume with a saved recovery code</summary>
      <form id="recover-resume-form" class="stack-form">
        <label for="recover-resume-username">Hacker News username</label>
        <input
          id="recover-resume-username"
          name="username"
          autocomplete="username"
          maxlength="32"
          required
        />
        <label for="recover-resume-code">Recovery code</label>
        <input id="recover-resume-code" name="code" required />
        <button type="submit">Resume recovery</button>
      </form>
    </details>
    <p class="muted"><a href="/claim">Back to linking</a>.</p>`.toString();

  return documentShell({
    title: "Recover access | Hack and Chat",
    body,
    currentPath: "/recover",
    noindex: true
  });
}
