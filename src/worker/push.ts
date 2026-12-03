import type { Context } from "hono";
import type { Env } from "../shared/env";
import type { AppEnv } from "../shared/env";
import { parsePositiveInt } from "../shared/ids";
import { errorMessage, log } from "../shared/log";
import { hashPushClickSignature, verifyPushClick } from "../shared/push";

export interface PushClick {
  subscriptionId: number;
  expiresAt: number;
  signature: string;
  storyId: number | null;
  commentId: number;
  digestId?: number;
  kind?: "reply" | "topic";
}

export async function applyPushClick(env: Env, click: PushClick): Promise<boolean> {
  const kind = click.kind ?? (click.digestId ? "topic" : "reply");
  if (
    !(await verifyPushClick(
      env,
      click.subscriptionId,
      click.expiresAt,
      click.signature,
      click.storyId,
      click.commentId,
      Math.floor(Date.now() / 1000),
      kind
    ))
  ) {
    return false;
  }

  const subscription = await env.DB.prepare("SELECT id FROM push_subs WHERE id = ?")
    .bind(click.subscriptionId)
    .first<{ id: number }>();
  if (!subscription) {
    return false;
  }

  const now = Math.floor(Date.now() / 1000);
  const sigHash = await hashPushClickSignature(click.signature);
  const consumed = await env.DB.prepare(
    "INSERT INTO push_clicks (sig_hash, subscription_id, used_at, kind) VALUES (?, ?, ?, ?) ON CONFLICT(sig_hash) DO NOTHING"
  )
    .bind(sigHash, click.subscriptionId, now, kind)
    .run();
  if ((consumed.meta.changes ?? 0) === 0) {
    return false;
  }

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE push_subs SET last_used_at = ?, disabled_at = NULL, last_click_sig = ? WHERE id = ?"
    ).bind(now, click.signature, click.subscriptionId),
    env.DB.prepare(
      "UPDATE claims SET last_seen_at = ? WHERE username = (SELECT username FROM push_subs WHERE id = ?)"
    ).bind(now, click.subscriptionId)
  ]);

  if (click.digestId) {
    await env.DB.prepare(
      `UPDATE topic_digests
          SET read_at = COALESCE(read_at, ?)
        WHERE id = ?
          AND username = (SELECT username FROM push_subs WHERE id = ?)
          AND deleted_at IS NULL`
    )
      .bind(now, click.digestId, click.subscriptionId)
      .run();
  }

  return true;
}

export async function recordPushClick(c: Context<AppEnv>): Promise<void> {
  if (c.req.query("ref") !== "push") {
    return;
  }

  const subscriptionId = parsePositiveInt(c.req.query("sub"));
  const expiresAt = parsePositiveInt(c.req.query("exp"));
  const signature = c.req.query("sig");
  const digestId = parsePositiveInt(c.req.query("digest"));
  const commentId = digestId ?? parsePositiveInt(c.req.query("comment"));
  if (subscriptionId === null || expiresAt === null || !signature || commentId === null) {
    return;
  }

  try {
    await applyPushClick(c.env, {
      subscriptionId,
      expiresAt,
      signature,
      storyId: digestId ? null : parsePositiveInt(c.req.query("id")),
      commentId,
      digestId: digestId ?? undefined,
      kind: digestId ? "topic" : "reply"
    });
  } catch (error) {
    log("warn", "push_click_failed", {
      subscriptionId,
      error: errorMessage(error)
    });
  }
}
