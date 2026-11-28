import type { Env } from "../shared/env";
import { fetchItem } from "../shared/hn";
import { errorMessage, log } from "../shared/log";

const REVALIDATE_INTERVAL_SECONDS = 6 * 60 * 60;
const REVALIDATE_LIMIT = 10;

export async function revalidateDeletedNotifications(env: Env): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const rows = await env.DB.prepare(
    `SELECT id, comment_id
       FROM notifications
      WHERE deleted_at IS NULL
        AND (checked_at IS NULL OR checked_at < ?)
      ORDER BY COALESCE(checked_at, 0) ASC
      LIMIT ?`
  )
    .bind(now - REVALIDATE_INTERVAL_SECONDS, REVALIDATE_LIMIT)
    .all<{ id: number; comment_id: number }>();

  for (const row of rows.results ?? []) {
    try {
      const item = await fetchItem(env, row.comment_id);
      if (!item || item.deleted || item.dead) {
        await env.DB.prepare("UPDATE notifications SET deleted_at = ?, checked_at = ? WHERE id = ?")
          .bind(now, now, row.id)
          .run();
      } else {
        await env.DB.prepare("UPDATE notifications SET checked_at = ? WHERE id = ?")
          .bind(now, row.id)
          .run();
      }
    } catch (error) {
      log("warn", "notification_revalidation_failed", {
        notificationId: row.id,
        error: errorMessage(error)
      });
    }
  }
}
