import { html, raw } from "hono/html";
import { HN_ORIGIN } from "../shared/config";
import { relativeTime } from "../shared/time";
import { truncateText } from "../shared/sanitize";
import type { Env } from "../shared/env";
import { documentShell } from "./render";

const PAGE_SIZE = 30;

export type InboxFilter = "all" | "unread" | "dismissed";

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
}

export async function getUnreadCount(env: Env, username: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n
       FROM notifications
      WHERE username = ?
        AND read_at IS NULL
        AND dismissed_at IS NULL
        AND deleted_at IS NULL`
  )
    .bind(username)
    .first<{ n: number }>();

  return row?.n ?? 0;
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
            parent_excerpt, created_at, read_at, dismissed_at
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

function filterLink(filter: InboxFilter, current: InboxFilter, label: string): string {
  const active = filter === current;
  return html`<a href="/notifications?filter=${filter}" ${active ? raw(' aria-current="page"') : ""}
    >${label}</a
  >`.toString();
}

function notificationRow(row: NotificationRow): string {
  const dismissed = row.dismissed_at !== null;
  const unread = row.read_at === null && !dismissed;
  const thread = row.story_id
    ? `${HN_ORIGIN}/item?id=${row.story_id}`
    : `${HN_ORIGIN}/item?id=${row.comment_id}`;

  return html`<li
    class="notification${unread ? " is-unread" : ""}${dismissed ? " is-dismissed" : ""}"
    data-notification-id="${row.id}"
  >
    <div class="notification-meta">
      <input
        type="checkbox"
        class="notification-select"
        data-notification-id="${row.id}"
        aria-label="Select reply from ${row.author}"
      />
      <strong>${row.author}</strong> · ${relativeTime(row.created_at)}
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
          ? html`<a href="${HN_ORIGIN}/item?id=${row.parent_id}" rel="noreferrer">View parent ↗</a>`
          : ""
      }
      <a href="${HN_ORIGIN}/item?id=${row.comment_id}" rel="noreferrer">Open reply on HN ↗</a>
      <a href="/reply?id=${row.comment_id}">Reply</a>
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
}

export function renderInboxPage(options: InboxPageOptions): string {
  const body = html`<section class="page-heading">
      <p class="eyebrow">Signed in as ${options.username}</p>
      <h1>Inbox</h1>
      <p class="muted">
        <span id="unread-count">${options.unread}</span> unread
        ${options.unread === 1 ? "reply" : "replies"}.
        ${options.verified ? "Verified account." : html`<a href="/claim">Verify your account</a> for push access.`}
      </p>
    </section>
    <nav class="inbox-filters" aria-label="Inbox filters">
      ${raw(filterLink("all", options.filter, "All"))}
      ${raw(filterLink("unread", options.filter, "Unread"))}
      ${raw(filterLink("dismissed", options.filter, "Dismissed"))}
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
        <button type="submit" class="text-button">Log out</button>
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
                  ? "No unread replies."
                  : "No replies yet. Comments that reply to your claimed comments will appear here."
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
    noindex: true
  });
}

export function renderInboxSignedOut(): string {
  const body = html`<section class="page-heading">
      <h1>Inbox</h1>
      <p class="muted">
        Claim your Hacker News username to see replies to your comments in one place.
      </p>
    </section>
    <p class="notice">
      <a class="button-link" href="/claim">Claim a username</a>
      <a class="button-link secondary" href="/pair">Pair an existing device</a>
    </p>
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
  const body = html`<section class="page-heading">
      <p class="eyebrow">No password required</p>
      <h1>Claim your username</h1>
      <p class="muted">
        Enter your Hacker News username. We validate it against the public HN profile and create a
        private inbox for replies to your comments.
      </p>
    </section>
    <noscript>
      <p class="notice">JavaScript is required to claim and verify a username.</p>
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
    <form id="claim-form" class="stack-form" method="post" action="/claim">
      <label for="claim-username">Hacker News username</label>
      <input id="claim-username" name="username" autocomplete="username" maxlength="32" required />
      <button type="submit">Claim username</button>
    </form>
    <p id="backfill-status" class="muted" role="status" aria-live="polite">
      ${options.username ? "History is loading…" : ""}
    </p>
    <div id="claim-result" class="claim-result" role="status" aria-live="polite">
      ${
        options.username
          ? html`<p>
              Signed in as <strong>${options.username}</strong>.
              ${options.verified ? " Verified." : ""}
            </p>`
          : ""
      }
      ${
        options.username && !options.verified && !options.verificationText
          ? html`<button type="button" id="start-verify">Start optional verification</button>`
          : ""
      }
      ${
        options.verificationText
          ? html`<p>
                Optional: paste this into your HN profile “about” to verify:
                <code>${options.verificationText}</code>
              </p>
              <button
                type="button"
                id="verify-check"
                data-token="${options.verificationToken ?? ""}"
              >
                I have added it
              </button>`
          : ""
      }
    </div>
    <p class="muted">
      Already claimed on another device? <a href="/pair">Pair this device</a>. Read the
      <a href="/privacy">privacy policy</a>.
    </p>`.toString();

  return documentShell({
    title: "Claim username | Hack and Chat",
    body,
    currentPath: "/claim",
    noindex: true
  });
}

export function renderPairPage(
  options: { username?: string; turnstileSiteKey?: string } = {}
): string {
  const body = html`<section class="page-heading">
      <h1>Pair a device</h1>
      <p class="muted">
        Pairing adds this browser to an existing claim without sharing a password.
      </p>
    </section>
    ${
      options.username
        ? html`<p class="muted">Signed in as ${options.username}.</p>
            <form id="pair-mint" class="stack-form" method="post" action="/pair">
              <button type="submit">Create a 6-digit pairing code</button>
            </form>
            <p id="pair-code" class="pair-code" role="status" aria-live="polite"></p>
            <button type="button" id="copy-pair" class="text-button" hidden>
              Copy code + pairing ID
            </button>
            <div id="pair-qr" class="pair-qr" hidden></div>`
        : ""
    }
    <noscript>
      <p class="notice">JavaScript is required to pair a device.</p>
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
    <form id="pair-redeem" class="stack-form" method="post" action="/pair">
      <label for="pair-username">Hacker News username</label>
      <input id="pair-username" name="username" autocomplete="username" maxlength="32" required />
      <label for="pair-code-input">Pairing code</label>
      <input
        id="pair-code-input"
        name="code"
        inputmode="numeric"
        pattern="[0-9]{6}"
        maxlength="6"
        required
      />
      <label for="pair-id-input">Pairing ID</label>
      <input id="pair-id-input" name="pair_id" maxlength="64" required />
      <button type="submit">Pair this device</button>
    </form>
    <p id="pair-result" class="claim-result" role="status" aria-live="polite"></p>`.toString();

  return documentShell({
    title: "Pair a device | Hack and Chat",
    body,
    currentPath: "/pair",
    noindex: true
  });
}

export function renderRecoverPage(options: { turnstileSiteKey?: string } = {}): string {
  const body = html`<section class="page-heading">
      <p class="eyebrow">Profile proof</p>
      <h1>Recover an unverified claim</h1>
      <p class="muted">
        If you claimed a username but lost this browser’s cookie, prove ownership through your
        public Hacker News profile. Unverified claims recover immediately; verified claims require a
        24-hour cooldown before the new session is issued.
      </p>
    </section>
    <noscript>
      <p class="notice">JavaScript is required to recover a claim.</p>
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
    <p class="muted"><a href="/claim">Back to claiming</a>.</p>`.toString();

  return documentShell({
    title: "Recover a claim | Hack and Chat",
    body,
    currentPath: "/recover",
    noindex: true
  });
}
