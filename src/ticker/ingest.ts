import { WATCH } from "../shared/config";
import type { Env } from "../shared/env";
import { fetchItem, searchCommentsByDate } from "../shared/hn";
import type { AlgoliaCommentHit, HnItem } from "../shared/hn";
import { alert } from "../shared/alert";
import { errorMessage, log } from "../shared/log";
import { parsePreferences } from "../shared/prefs";
import type { Preferences } from "../shared/prefs";
import { plainTextFromHtml, truncateText } from "../shared/sanitize";
import { enqueuePush } from "./push";

const WINDOW_SECONDS = 60;
const OVERLAP_SECONDS = 30;
const CATCHUP_SECONDS = 2 * 60 * 60;
const TAIL_WINDOW_SECONDS = 15 * 60;
const TAIL_INTERVAL_SECONDS = 10 * 60;
const MAX_WINDOWS_PER_TICK = 10;
const MAX_WINDOW_PAGES = 10;
const MAX_TICK_HITS = 5_000;
const FETCH_BUDGET = 300;
const FETCH_WAVE = 1;
const PENDING_LIMIT = 100;
const PENDING_MAX_ATTEMPTS = 3;
const PENDING_PER_AUTHOR_LIMIT = 50;
const PENDING_TOTAL_CAP = 10_000;
const PENDING_EXPIRY_SECONDS = 2 * 60 * 60;
const CLAIM_CACHE_TTL_MS = 60_000;
const WATCH_EVENTS_PER_TICK = 500;

interface ClaimState {
  username: string;
  notifySince: number;
  prefs: Preferences;
  verifiedAt: number | null;
}

interface Target {
  username: string;
  claim: ClaimState;
  kind: "reply" | "story";
  parentItem: HnItem | null;
}

interface PendingRow {
  comment_id: number;
  parent_id: number | null;
  story_id: number | null;
  author: string;
  created_at: number;
  story_title: string | null;
  attempts: number;
}

class Budget {
  used = 0;
  readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  take(): boolean {
    if (this.used >= this.max) {
      return false;
    }
    this.used += 1;
    return true;
  }
}

const claimCache = new Map<string, { at: number; claim: ClaimState | null }>();

export function resetClaimsCache(): void {
  claimCache.clear();
}

function dayKey(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString().slice(0, 10);
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

async function getClaim(env: Env, username: string): Promise<ClaimState | null> {
  const cached = claimCache.get(username);
  if (cached && Date.now() - cached.at < CLAIM_CACHE_TTL_MS) {
    return cached.claim;
  }

  const row = await env.DB.prepare(
    "SELECT username, notify_since, prefs_json, verified_at FROM claims WHERE username = ?"
  )
    .bind(username)
    .first<{
      username: string;
      notify_since: number;
      prefs_json: string;
      verified_at: number | null;
    }>();

  const claim = row
    ? {
        username: row.username,
        notifySince: row.notify_since,
        prefs: parsePreferences(row.prefs_json),
        verifiedAt: row.verified_at
      }
    : null;

  claimCache.set(username, { at: Date.now(), claim });
  return claim;
}

async function loadClaimedComments(env: Env, ids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  for (const batch of chunks(ids, 100)) {
    if (batch.length === 0) {
      continue;
    }
    const rows = await env.DB.prepare(
      `SELECT comment_id, username FROM claimed_comments
        WHERE comment_id IN (${batch.map(() => "?").join(",")})`
    )
      .bind(...batch)
      .all<{ comment_id: number; username: string }>();
    for (const row of rows.results ?? []) {
      map.set(row.comment_id, row.username);
    }
  }
  return map;
}

interface WatchRow {
  username: string;
  story_title: string | null;
  created_at: number;
  prefs: Preferences;
}

async function loadWatchedStories(
  env: Env,
  ids: number[],
  now: number
): Promise<Map<number, WatchRow[]>> {
  const map = new Map<number, WatchRow[]>();
  for (const batch of chunks(ids, 99)) {
    if (batch.length === 0) {
      continue;
    }
    const rows = await env.DB.prepare(
      `SELECT ws.username, ws.story_id, ws.story_title, ws.created_at, c.prefs_json, c.verified_at
         FROM watched_stories ws
         JOIN claims c ON c.username = ws.username
        WHERE ws.story_id IN (${batch.map(() => "?").join(",")}) AND ws.expires_at > ?`
    )
      .bind(...batch, now)
      .all<{
        username: string;
        story_id: number;
        story_title: string | null;
        created_at: number;
        prefs_json: string;
        verified_at: number | null;
      }>();
    for (const row of rows.results ?? []) {
      if (row.verified_at === null) {
        continue;
      }
      const list = map.get(row.story_id) ?? [];
      list.push({
        username: row.username,
        story_title: row.story_title,
        created_at: row.created_at,
        prefs: parsePreferences(row.prefs_json)
      });
      map.set(row.story_id, list);
    }
  }
  return map;
}

async function processWatchHit(
  env: Env,
  hit: AlgoliaCommentHit,
  watches: WatchRow[],
  budget: Budget,
  now: number
): Promise<void> {
  if (watches.length === 0 || hit.story_id === null || !hit.author) {
    return;
  }

  const commentId = Number(hit.objectID);
  if (!Number.isSafeInteger(commentId)) {
    return;
  }

  const latestSnippet = hit.comment_text
    ? truncateText(plainTextFromHtml(hit.comment_text), 160) || null
    : null;

  const eligible = watches.filter(
    (watch) =>
      watch.username !== hit.author &&
      hit.created_at_i >= watch.created_at - 60 &&
      !watch.prefs.mutes.includes(hit.author ?? "")
  );
  if (eligible.length === 0) {
    return;
  }

  const allowed: WatchRow[] = [];
  for (const watch of eligible) {
    if (!budget.take()) {
      log("warn", "watch_budget_exhausted", {
        storyId: hit.story_id,
        skipped: eligible.length - allowed.length
      });
      break;
    }
    allowed.push(watch);
  }
  if (allowed.length === 0) {
    return;
  }

  for (const batch of chunks(allowed, 33)) {
    let newUsernames: string[];
    try {
      const seen = await env.DB.prepare(
        `INSERT INTO watch_seen (username, comment_id, created_at)
         VALUES ${batch.map(() => "(?, ?, ?)").join(", ")}
         ON CONFLICT(username, comment_id) DO NOTHING
         RETURNING username`
      )
        .bind(...batch.flatMap((watch) => [watch.username, commentId, now]))
        .all<{ username: string }>();
      newUsernames = (seen.results ?? []).map((row) => row.username);
    } catch (error) {
      log("warn", "watch_seen_failed", {
        commentId,
        error: errorMessage(error)
      });
      continue;
    }

    const newSet = new Set(newUsernames);
    const pendingRows = batch.filter((watch) => newSet.has(watch.username));
    if (pendingRows.length === 0) {
      continue;
    }

    try {
      await env.DB.batch(
        pendingRows.map((watch) =>
          env.DB.prepare(
            `INSERT INTO watch_pending
               (username, story_id, story_title, comment_count, latest_comment_id,
                latest_parent_id, latest_author, latest_snippet, first_at, last_at, due_at)
             VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(username, story_id) DO UPDATE SET
               comment_count = watch_pending.comment_count + 1,
               latest_comment_id = CASE
                 WHEN excluded.last_at >= watch_pending.last_at THEN excluded.latest_comment_id
                 ELSE watch_pending.latest_comment_id
               END,
               latest_parent_id = CASE
                 WHEN excluded.last_at >= watch_pending.last_at THEN excluded.latest_parent_id
                 ELSE watch_pending.latest_parent_id
               END,
               latest_author = CASE
                 WHEN excluded.last_at >= watch_pending.last_at THEN excluded.latest_author
                 ELSE watch_pending.latest_author
               END,
               latest_snippet = CASE
                 WHEN excluded.last_at >= watch_pending.last_at THEN excluded.latest_snippet
                 ELSE watch_pending.latest_snippet
               END,
               last_at = MAX(watch_pending.last_at, excluded.last_at),
               story_title = COALESCE(excluded.story_title, watch_pending.story_title)`
          ).bind(
            watch.username,
            hit.story_id,
            hit.story_title ?? watch.story_title,
            commentId,
            hit.parent_id,
            hit.author,
            latestSnippet,
            now,
            hit.created_at_i,
            now + WATCH.batchSeconds
          )
        )
      );
    } catch (error) {
      log("warn", "watch_pending_failed", {
        commentId,
        error: errorMessage(error)
      });
      await env.DB.prepare(
        `DELETE FROM watch_seen WHERE comment_id = ? AND username IN (${pendingRows
          .map(() => "?")
          .join(",")})`
      )
        .bind(commentId, ...pendingRows.map((watch) => watch.username))
        .run()
        .catch(() => undefined);
    }
  }
}

interface WatchDigestRow {
  username: string;
  story_id: number;
  story_title: string | null;
  comment_count: number;
  latest_comment_id: number;
  latest_parent_id: number | null;
  latest_author: string;
  latest_snippet: string | null;
  prefs_json: string;
}

async function flushWatchDigests(env: Env, now: number, depth = 0): Promise<void> {
  const rows = await env.DB.prepare(
    `SELECT wp.username, wp.story_id, wp.story_title, wp.comment_count,
            wp.latest_comment_id, wp.latest_parent_id, wp.latest_author, wp.latest_snippet,
            c.prefs_json
       FROM watch_pending wp
       JOIN claims c ON c.username = wp.username
      WHERE wp.due_at <= ? AND c.verified_at IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM watched_stories ws
           WHERE ws.username = wp.username AND ws.story_id = wp.story_id
             AND ws.expires_at > ?
        )
      ORDER BY wp.due_at ASC
      LIMIT ?`
  )
    .bind(now, now, WATCH.flushLimit)
    .all<WatchDigestRow>();

  for (const row of rows.results ?? []) {
    const count = Math.max(1, row.comment_count);
    const noun = count === 1 ? "comment" : "comments";
    const snippet = row.latest_snippet
      ? `${count} new ${noun} in this thread. Latest from ${row.latest_author}: ${row.latest_snippet}`
      : `${count} new ${noun} in this thread.`;

    const pendingReply = await env.DB.prepare(
      "SELECT 1 AS present FROM notify_pending WHERE comment_id = ?"
    )
      .bind(row.latest_comment_id)
      .first<{ present: number }>();
    if (pendingReply) {
      await env.DB.prepare(
        "UPDATE watch_pending SET due_at = ? WHERE username = ? AND story_id = ?"
      )
        .bind(now + 60, row.username, row.story_id)
        .run();
      continue;
    }

    try {
      const insert = await env.DB.prepare(
        `INSERT INTO notifications
           (username, comment_id, story_id, parent_id, author, story_title, snippet,
            parent_excerpt, created_at, kind)
         SELECT ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'watch'
          WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
         ON CONFLICT(username, comment_id) DO NOTHING
         RETURNING id`
      )
        .bind(
          row.username,
          row.latest_comment_id,
          row.story_id,
          row.latest_parent_id,
          row.latest_author,
          row.story_title,
          snippet,
          now,
          row.username
        )
        .run<{ id: number }>();

      await env.DB.prepare("DELETE FROM watch_pending WHERE username = ? AND story_id = ?")
        .bind(row.username, row.story_id)
        .run();

      const notificationId = insert.results?.[0]?.id;
      if (notificationId === undefined) {
        continue;
      }

      await enqueuePush(env, {
        username: row.username,
        notificationId,
        commentId: row.latest_comment_id,
        storyId: row.story_id,
        author: row.latest_author,
        storyTitle: row.story_title,
        snippet,
        prefs: parsePreferences(row.prefs_json),
        now,
        kind: "watch",
        count
      });
    } catch (error) {
      log("warn", "watch_digest_failed", {
        username: row.username,
        storyId: row.story_id,
        error: errorMessage(error)
      });
      await env.DB.prepare(
        "UPDATE watch_pending SET due_at = ? WHERE username = ? AND story_id = ?"
      )
        .bind(now + 60, row.username, row.story_id)
        .run();
    }
  }

  if ((rows.results?.length ?? 0) >= WATCH.flushLimit) {
    if (depth < 2) {
      await flushWatchDigests(env, now, depth + 1);
      return;
    }
    const backlog = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM watch_pending WHERE due_at <= ?"
    )
      .bind(now)
      .first<{ n: number }>();
    if ((backlog?.n ?? 0) > 0) {
      log("warn", "watch_digest_backlog", { due: backlog?.n ?? 0 });
    }
  }
}

async function loadClaimedStories(env: Env, ids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  for (const batch of chunks(ids, 100)) {
    if (batch.length === 0) {
      continue;
    }
    const rows = await env.DB.prepare(
      `SELECT story_id, username FROM claimed_stories
        WHERE story_id IN (${batch.map(() => "?").join(",")})`
    )
      .bind(...batch)
      .all<{ story_id: number; username: string }>();
    for (const row of rows.results ?? []) {
      map.set(row.story_id, row.username);
    }
  }
  return map;
}

async function loadCommentAuthors(env: Env, ids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  for (const batch of chunks(ids, 100)) {
    if (batch.length === 0) {
      continue;
    }
    const rows = await env.DB.prepare(
      `SELECT comment_id, author FROM comment_authors
        WHERE comment_id IN (${batch.map(() => "?").join(",")})`
    )
      .bind(...batch)
      .all<{ comment_id: number; author: string }>();
    for (const row of rows.results ?? []) {
      map.set(row.comment_id, row.author);
    }
  }
  return map;
}

async function cacheAuthor(env: Env, commentId: number, author: string): Promise<void> {
  if (author) {
    const purged = await env.DB.prepare("SELECT username FROM purged_claims WHERE username = ?")
      .bind(author)
      .first<{ username: string }>();
    if (purged) {
      return;
    }
  }
  await env.DB.prepare(
    `INSERT INTO comment_authors (comment_id, author, checked_at)
     VALUES (?, ?, ?)
     ON CONFLICT(comment_id) DO UPDATE SET author = excluded.author, checked_at = excluded.checked_at`
  )
    .bind(commentId, author, Math.floor(Date.now() / 1000))
    .run();
}

async function resolveTarget(
  env: Env,
  hit: AlgoliaCommentHit,
  claimedComments: Map<number, string>,
  claimedStories: Map<number, string>,
  commentAuthors: Map<number, string>,
  budget: Budget
): Promise<Target | "retry" | "deferred" | null> {
  if (hit.parent_id === null || hit.story_id === null || !hit.author) {
    return null;
  }

  if (hit.parent_id === hit.story_id) {
    const username = claimedStories.get(hit.story_id);
    if (username) {
      const claim = await getClaim(env, username);
      if (!claim) {
        return null;
      }
      return { username: claim.username, claim, kind: "story", parentItem: null };
    }

    if (!budget.take()) {
      return "deferred";
    }

    let story: HnItem | null;
    try {
      story = await fetchItem(env, hit.story_id);
    } catch {
      return "retry";
    }

    if (!story || !story.by || story.dead || story.deleted) {
      return null;
    }

    const claim = await getClaim(env, story.by);
    if (!claim) {
      return null;
    }

    await env.DB.prepare(
      `INSERT INTO claimed_stories (story_id, username, created_at_i)
       SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
       ON CONFLICT(story_id) DO NOTHING`
    )
      .bind(hit.story_id, claim.username, story.time ?? hit.created_at_i, claim.username)
      .run();
    claimedStories.set(hit.story_id, claim.username);

    return { username: claim.username, claim, kind: "story", parentItem: null };
  }

  const claimedUsername = claimedComments.get(hit.parent_id);
  if (claimedUsername) {
    const claim = await getClaim(env, claimedUsername);
    if (!claim) {
      return null;
    }
    return { username: claim.username, claim, kind: "reply", parentItem: null };
  }

  const cachedAuthor = commentAuthors.get(hit.parent_id);
  if (cachedAuthor !== undefined) {
    if (!cachedAuthor) {
      return null;
    }
    const claim = await getClaim(env, cachedAuthor);
    if (!claim) {
      return null;
    }
    await env.DB.prepare(
      `INSERT INTO claimed_comments (comment_id, username, created_at_i)
       SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
       ON CONFLICT(comment_id) DO NOTHING`
    )
      .bind(hit.parent_id, claim.username, hit.created_at_i, claim.username)
      .run();
    return { username: claim.username, claim, kind: "reply", parentItem: null };
  }

  if (!budget.take()) {
    return "deferred";
  }

  let parent: HnItem | null;
  try {
    parent = await fetchItem(env, hit.parent_id);
  } catch {
    return "retry";
  }

  // Firestore returns null for a missing parent; only then cache an empty author.
  if (parent === null) {
    await cacheAuthor(env, hit.parent_id, "");
    return null;
  }

  const parentAuthor = parent.by ?? "";
  await cacheAuthor(env, hit.parent_id, parentAuthor);

  if (!parentAuthor) {
    return null;
  }

  const claim = await getClaim(env, parentAuthor);
  if (!claim) {
    return null;
  }

  await env.DB.prepare(
    `INSERT INTO claimed_comments (comment_id, username, created_at_i)
     SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
     ON CONFLICT(comment_id) DO NOTHING`
  )
    .bind(hit.parent_id, claim.username, parent.time ?? hit.created_at_i, claim.username)
    .run();

  return {
    username: claim.username,
    claim,
    kind: "reply",
    parentItem: parent
  };
}

async function capAllows(
  env: Env,
  username: string,
  commentId: number,
  storyId: number,
  author: string,
  now: number
): Promise<boolean> {
  const day = dayKey(now);
  const seen = await env.DB.prepare(
    "SELECT 1 AS present FROM cap_seen WHERE username = ? AND comment_id = ?"
  )
    .bind(username, commentId)
    .first<{ present: number }>();

  if (seen) {
    return false;
  }

  const [story, authorCount] = await Promise.all([
    env.DB.prepare(
      `SELECT n FROM cap_counters WHERE username = ? AND kind = 'inbox_story' AND scope_id = ? AND day = ?`
    )
      .bind(username, String(storyId), day)
      .first<{ n: number }>(),
    env.DB.prepare(
      `SELECT n FROM cap_counters WHERE username = ? AND kind = 'inbox_author' AND scope_id = ? AND day = ?`
    )
      .bind(username, author, day)
      .first<{ n: number }>()
  ]);

  if ((story?.n ?? 0) >= 20 || (authorCount?.n ?? 0) >= 10) {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed)
         VALUES (?, 'inbox_story', ?, ?, 0, 1)
         ON CONFLICT(username, kind, scope_id, day) DO UPDATE SET suppressed = suppressed + 1`
      ).bind(username, String(storyId), day),
      env.DB.prepare(
        `INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed)
         VALUES (?, 'inbox_author', ?, ?, 0, 1)
         ON CONFLICT(username, kind, scope_id, day) DO UPDATE SET suppressed = suppressed + 1`
      ).bind(username, author, day)
    ]);
    return false;
  }

  return true;
}

async function commitCap(
  env: Env,
  username: string,
  commentId: number,
  storyId: number,
  author: string,
  now: number
): Promise<void> {
  const day = dayKey(now);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO cap_seen (username, comment_id, day)
       SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
       ON CONFLICT(username, comment_id) DO NOTHING`
    ).bind(username, commentId, day, username),
    env.DB.prepare(
      `INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed)
       SELECT ?, 'inbox_story', ?, ?, 1, 0
        WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
       ON CONFLICT(username, kind, scope_id, day) DO UPDATE SET n = n + 1`
    ).bind(username, String(storyId), day, username),
    env.DB.prepare(
      `INSERT INTO cap_counters (username, kind, scope_id, day, n, suppressed)
       SELECT ?, 'inbox_author', ?, ?, 1, 0
        WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
       ON CONFLICT(username, kind, scope_id, day) DO UPDATE SET n = n + 1`
    ).bind(username, author, day, username)
  ]);
}

async function insertDlq(
  env: Env,
  hit: AlgoliaCommentHit,
  username: string | null,
  reason: string,
  now: number
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO notify_dlq (comment_id, username, payload, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(comment_id) DO UPDATE SET
       payload = excluded.payload,
       created_at = excluded.created_at`
  )
    .bind(Number(hit.objectID), username, JSON.stringify({ hit, reason }), now)
    .run();
  await alert(env, "notification_dlq", {
    commentId: hit.objectID,
    reason
  });
}

async function insertPending(
  env: Env,
  hit: AlgoliaCommentHit,
  kind: "reply" | "story",
  now: number,
  username: string | null = null
): Promise<void> {
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM notify_pending").first<{
    n: number;
  }>();
  if ((count?.n ?? 0) >= PENDING_TOTAL_CAP) {
    await insertDlq(env, hit, username, "pending_cap", now);
    return;
  }

  await env.DB.prepare(
    `INSERT INTO notify_pending
       (comment_id, parent_id, story_id, author, created_at, story_title, kind, attempts, next_attempt_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(comment_id) DO UPDATE SET next_attempt_at = excluded.next_attempt_at`
  )
    .bind(
      Number(hit.objectID),
      hit.parent_id,
      hit.story_id,
      hit.author ?? "",
      hit.created_at_i,
      hit.story_title,
      kind,
      now + 60
    )
    .run();
}

async function processHit(
  env: Env,
  hit: AlgoliaCommentHit,
  claimedComments: Map<number, string>,
  claimedStories: Map<number, string>,
  commentAuthors: Map<number, string>,
  budget: Budget,
  now: number
): Promise<"inserted" | "skipped" | "retry" | "deferred"> {
  const commentId = Number(hit.objectID);
  if (!Number.isSafeInteger(commentId) || !hit.author) {
    return "skipped";
  }

  const resolved = await resolveTarget(
    env,
    hit,
    claimedComments,
    claimedStories,
    commentAuthors,
    budget
  );

  if (resolved === "retry" || resolved === "deferred") {
    const pendingKind =
      hit.parent_id !== null && hit.parent_id === hit.story_id ? "story" : "reply";
    await insertPending(env, hit, pendingKind, now);
    return resolved;
  }

  if (!resolved) {
    return "skipped";
  }

  const target = resolved;

  if (target.kind === "reply" && !target.claim.prefs.replies) {
    return "skipped";
  }
  if (target.kind === "story" && !target.claim.prefs.storyReplies) {
    return "skipped";
  }
  if (target.claim.username === hit.author) {
    return "skipped";
  }
  if (hit.created_at_i < target.claim.notifySince - 60) {
    return "skipped";
  }
  if (target.claim.prefs.mutes.includes(hit.author)) {
    return "skipped";
  }

  if (!budget.take()) {
    await insertPending(env, hit, target.kind, now, target.username);
    return "deferred";
  }

  let comment: HnItem | null;
  try {
    comment = await fetchItem(env, commentId);
  } catch {
    await insertPending(env, hit, target.kind, now, target.username);
    return "retry";
  }

  if (!comment || comment.dead || comment.deleted) {
    return "skipped";
  }

  if (!(await capAllows(env, target.username, commentId, hit.story_id ?? 0, hit.author, now))) {
    return "skipped";
  }

  const snippet = truncateText(plainTextFromHtml(comment.text ?? ""), 240) || null;
  const parentExcerpt =
    (target.parentItem?.text
      ? truncateText(plainTextFromHtml(target.parentItem.text), 160)
      : null) || null;

  const insert = await env.DB.prepare(
    `INSERT INTO notifications
       (username, comment_id, story_id, parent_id, author, story_title, snippet,
        parent_excerpt, created_at, kind)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM claims WHERE username = ?)
     ON CONFLICT(username, comment_id) DO NOTHING
     RETURNING id`
  )
    .bind(
      target.username,
      commentId,
      hit.story_id,
      hit.parent_id,
      hit.author,
      hit.story_title,
      snippet,
      parentExcerpt,
      hit.created_at_i,
      target.kind,
      target.username
    )
    .run<{ id: number }>();

  const notificationId = insert.results?.[0]?.id;
  if (notificationId === undefined) {
    return "skipped";
  }

  await commitCap(env, target.username, commentId, hit.story_id ?? 0, hit.author, now);

  if (target.claim.verifiedAt !== null) {
    await enqueuePush(env, {
      username: target.username,
      notificationId,
      commentId,
      storyId: hit.story_id,
      author: hit.author,
      storyTitle: hit.story_title,
      snippet,
      prefs: target.claim.prefs,
      now
    });
  }

  return "inserted";
}

async function processPending(
  env: Env,
  rows: PendingRow[],
  claimedComments: Map<number, string>,
  claimedStories: Map<number, string>,
  commentAuthors: Map<number, string>,
  budget: Budget,
  now: number
): Promise<void> {
  const perAuthor = new Map<string, number>();

  for (const row of rows) {
    const authorCount = perAuthor.get(row.author) ?? 0;
    if (authorCount >= PENDING_PER_AUTHOR_LIMIT) {
      await env.DB.prepare("UPDATE notify_pending SET next_attempt_at = ? WHERE comment_id = ?")
        .bind(now + 60, row.comment_id)
        .run();
      continue;
    }
    perAuthor.set(row.author, authorCount + 1);

    if (now - row.created_at > PENDING_EXPIRY_SECONDS) {
      await env.DB.prepare("DELETE FROM notify_pending WHERE comment_id = ?")
        .bind(row.comment_id)
        .run();
      continue;
    }

    const hit: AlgoliaCommentHit = {
      objectID: String(row.comment_id),
      parent_id: row.parent_id,
      story_id: row.story_id,
      author: row.author,
      created_at_i: row.created_at,
      story_title: row.story_title
    };

    const result = await processHit(
      env,
      hit,
      claimedComments,
      claimedStories,
      commentAuthors,
      budget,
      now
    );

    if (result === "deferred") {
      await env.DB.prepare("UPDATE notify_pending SET next_attempt_at = ? WHERE comment_id = ?")
        .bind(now + 60, row.comment_id)
        .run();
    } else if (result === "retry") {
      if (row.attempts + 1 >= PENDING_MAX_ATTEMPTS) {
        await insertDlq(env, hit, null, "attempts_exhausted", now);
        await env.DB.prepare("DELETE FROM notify_pending WHERE comment_id = ?")
          .bind(row.comment_id)
          .run();
      } else {
        await env.DB.prepare(
          "UPDATE notify_pending SET attempts = attempts + 1, next_attempt_at = ? WHERE comment_id = ?"
        )
          .bind(now + 60, row.comment_id)
          .run();
      }
    } else {
      await env.DB.prepare("DELETE FROM notify_pending WHERE comment_id = ?")
        .bind(row.comment_id)
        .run();
    }
  }
}

interface Window {
  since: number;
  until: number;
  tail: boolean;
}

async function loadPending(env: Env, now: number): Promise<PendingRow[]> {
  const rows = await env.DB.prepare(
    `SELECT comment_id, parent_id, story_id, author, created_at, story_title, attempts
       FROM notify_pending
      WHERE next_attempt_at <= ?
      ORDER BY next_attempt_at ASC
      LIMIT ?`
  )
    .bind(now, PENDING_LIMIT)
    .all<PendingRow>();

  return rows.results ?? [];
}

export async function markNotificationIdle(env: Env, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('notify_last_success', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    ).bind(now),
    env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('notify_tail_at', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    ).bind(now)
  ]);
}

export async function isTickerIdle(env: Env): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT
       EXISTS(SELECT 1 FROM claims LIMIT 1) AS claims,
       EXISTS(SELECT 1 FROM watched_stories WHERE expires_at > unixepoch() LIMIT 1) AS watches,
       EXISTS(SELECT 1 FROM notify_pending LIMIT 1) AS pending,
       EXISTS(SELECT 1 FROM watch_pending LIMIT 1) AS watch_pending,
       EXISTS(SELECT 1 FROM notifications WHERE deleted_at IS NULL LIMIT 1) AS notifications,
       EXISTS(SELECT 1 FROM push_subs LIMIT 1) AS push,
       EXISTS(SELECT 1 FROM topic_classify_queue WHERE next_attempt_at <= unixepoch() LIMIT 1) AS topic,
       EXISTS(SELECT 1 FROM topic_fanout WHERE next_attempt_at <= unixepoch() LIMIT 1) AS topic_fanout,
       EXISTS(
         SELECT 1 FROM topic_pending
          WHERE deferred_until IS NULL OR deferred_until <= unixepoch()
          LIMIT 1
       ) AS topic_pending,
       EXISTS(
         SELECT 1 FROM topic_digests
          WHERE push_state IN ('pending', 'failed')
            AND next_push_attempt_at <= unixepoch()
            AND read_at IS NULL
            AND dismissed_at IS NULL
            AND deleted_at IS NULL
          LIMIT 1
       ) AS topic_digest`
  ).first<{
    claims: number;
    watches: number;
    pending: number;
    watch_pending: number;
    notifications: number;
    push: number;
    topic: number;
    topic_fanout: number;
    topic_pending: number;
    topic_digest: number;
  }>();

  if (!row) {
    return true;
  }

  const topicWork =
    env.TOPIC_CLASSIFY_ENABLED === "1"
      ? row.topic + row.topic_fanout + row.topic_pending + row.topic_digest
      : 0;

  return (
    row.claims +
      row.watches +
      row.pending +
      row.watch_pending +
      row.notifications +
      row.push +
      topicWork ===
    0
  );
}

export async function runNotificationTick(env: Env): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const hasClaims = await env.DB.prepare("SELECT 1 AS present FROM claims LIMIT 1").first<{
    present: number;
  }>();

  if (!hasClaims) {
    await env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('notify_last_success', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    )
      .bind(now)
      .run();
    return;
  }

  const hasWatches = await env.DB.prepare(
    "SELECT 1 AS present FROM watched_stories WHERE expires_at > ? LIMIT 1"
  )
    .bind(now)
    .first<{ present: number }>();

  const [cursor, tailCursor] = await Promise.all([
    env.DB.prepare("SELECT value FROM cursor WHERE name = 'notify_last_success'").first<{
      value: number;
    }>(),
    env.DB.prepare("SELECT value FROM cursor WHERE name = 'notify_tail_at'").first<{
      value: number;
    }>()
  ]);

  const last = cursor?.value || now - 2 * WINDOW_SECONDS;
  const windows: Window[] = [];
  let start = Math.max(last - OVERLAP_SECONDS, now - CATCHUP_SECONDS);

  while (start < now && windows.length < MAX_WINDOWS_PER_TICK) {
    const until = Math.min(start + WINDOW_SECONDS, now);
    windows.push({ since: start, until, tail: false });
    start = until;
  }

  const tailDue = !tailCursor || now - tailCursor.value >= TAIL_INTERVAL_SECONDS;
  if (tailDue) {
    windows.push({
      since: Math.max(now - TAIL_WINDOW_SECONDS, 0),
      until: now,
      tail: true
    });
  }

  const hitsById = new Map<number, AlgoliaCommentHit>();
  let lastProcessed = last;
  let windowFailure = false;
  let tailSucceeded = false;

  for (const window of windows) {
    const windowHits: AlgoliaCommentHit[] = [];
    let expected = 0;
    let complete = false;
    let pages = 0;

    for (let page = 0; page < MAX_WINDOW_PAGES; page += 1) {
      let response;
      try {
        response = await searchCommentsByDate(env, {
          since: window.since,
          until: window.until + 1,
          hitsPerPage: 1000,
          page,
          includeCommentText: Boolean(hasWatches)
        });
      } catch (error) {
        log("error", "notification_scan_failed", {
          since: window.since,
          until: window.until,
          error: errorMessage(error)
        });
        windowFailure = true;
        break;
      }

      pages += 1;
      expected = response.nbHits;
      windowHits.push(...response.hits);

      if (windowHits.length >= expected) {
        complete = true;
        break;
      }
      if (response.hits.length === 0) {
        break;
      }
    }

    if (windowFailure) {
      break;
    }

    if (!complete) {
      log("warn", "notification_window_overflow", {
        since: window.since,
        until: window.until,
        nbHits: expected,
        returned: windowHits.length,
        pages
      });
      windowFailure = true;
      break;
    }

    for (const hit of windowHits) {
      const id = Number(hit.objectID);
      if (Number.isSafeInteger(id)) {
        hitsById.set(id, hit);
      }
    }

    if (window.tail) {
      tailSucceeded = true;
    } else {
      lastProcessed = window.until;
    }
  }

  const pending = await loadPending(env, now);
  const parentIds = [
    ...new Set(
      [
        ...[...hitsById.values()].map((hit) => hit.parent_id),
        ...pending.map((row) => row.parent_id)
      ].filter((id): id is number => id !== null)
    )
  ];
  const storyIds = [
    ...new Set(
      [
        ...[...hitsById.values()].map((hit) => hit.story_id),
        ...pending.map((row) => row.story_id)
      ].filter((id): id is number => id !== null)
    )
  ];

  const [claimedComments, claimedStories, commentAuthors, watchedStories] = await Promise.all([
    loadClaimedComments(env, parentIds),
    loadClaimedStories(env, storyIds),
    loadCommentAuthors(env, parentIds),
    loadWatchedStories(env, storyIds, now)
  ]);

  const budget = new Budget(FETCH_BUDGET);
  const watchBudget = new Budget(WATCH_EVENTS_PER_TICK);
  let insertFailure = false;

  try {
    await processPending(
      env,
      pending,
      claimedComments,
      claimedStories,
      commentAuthors,
      budget,
      now
    );
  } catch (error) {
    insertFailure = true;
    log("error", "notification_pending_failed", { error: errorMessage(error) });
  }

  const maxTickHits = Number(env.TICK_HIT_CAP) || MAX_TICK_HITS;
  let hits = [...hitsById.values()];

  if (hits.length > maxTickHits) {
    const overflow = hits.slice(maxTickHits);
    hits = hits.slice(0, maxTickHits);
    log("warn", "notification_tick_over_capacity", {
      hits: hits.length + overflow.length,
      queued: overflow.length
    });
    for (const hit of overflow) {
      try {
        await processWatchHit(
          env,
          hit,
          watchedStories.get(hit.story_id ?? 0) ?? [],
          watchBudget,
          now
        );
      } catch (error) {
        log("warn", "watch_insert_failed", {
          commentId: hit.objectID,
          error: errorMessage(error)
        });
      }
      const kind = hit.parent_id !== null && hit.parent_id === hit.story_id ? "story" : "reply";
      await insertPending(env, hit, kind, now);
    }
  }

  if (!insertFailure) {
    for (const wave of chunks(hits, FETCH_WAVE)) {
      const results = await Promise.all(
        wave.map(async (hit) => {
          try {
            const result = await processHit(
              env,
              hit,
              claimedComments,
              claimedStories,
              commentAuthors,
              budget,
              now
            );
            try {
              await processWatchHit(
                env,
                hit,
                watchedStories.get(hit.story_id ?? 0) ?? [],
                watchBudget,
                now
              );
            } catch (error) {
              log("warn", "watch_insert_failed", {
                commentId: hit.objectID,
                error: errorMessage(error)
              });
            }
            return result;
          } catch (error) {
            log("error", "notification_insert_failed", {
              commentId: hit.objectID,
              error: errorMessage(error)
            });
            return "retry" as const;
          }
        })
      );

      if (results.includes("retry")) {
        insertFailure = true;
        break;
      }
    }
  }

  try {
    await flushWatchDigests(env, now);
  } catch (error) {
    log("error", "watch_flush_failed", { error: errorMessage(error) });
  }

  if (!insertFailure && !windowFailure && lastProcessed > last) {
    await env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('notify_last_success', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    )
      .bind(lastProcessed)
      .run();
  }

  if (!insertFailure && tailSucceeded) {
    await env.DB.prepare(
      "INSERT INTO cursor (name, value) VALUES ('notify_tail_at', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value"
    )
      .bind(now)
      .run();
  }

  log("info", "notification_health", {
    lagSeconds: Math.max(0, now - last),
    windowFailure,
    insertFailure
  });
}
