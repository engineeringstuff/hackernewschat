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
}

export async function applyPushClick(env: Env, click: PushClick): Promise<boolean> {
  if (
    !(await verifyPushClick(
      env,
      click.subscriptionId,
      click.expiresAt,
      click.signature,
      click.storyId,
      click.commentId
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
    "INSERT INTO push_clicks (sig_hash, subscription_id, used_at) VALUES (?, ?, ?) ON CONFLICT(sig_hash) DO NOTHING"
  )
    .bind(sigHash, click.subscriptionId, now)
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

  return true;
}

export async function recordPushClick(c: Context<AppEnv>): Promise<void> {
  if (c.req.query("ref") !== "push") {
    return;
  }

  const subscriptionId = parsePositiveInt(c.req.query("sub"));
  const expiresAt = parsePositiveInt(c.req.query("exp"));
  const signature = c.req.query("sig");
  const commentId = parsePositiveInt(c.req.query("comment"));
  if (subscriptionId === null || expiresAt === null || !signature || commentId === null) {
    return;
  }

  try {
    await applyPushClick(c.env, {
      subscriptionId,
      expiresAt,
      signature,
      storyId: parsePositiveInt(c.req.query("id")),
      commentId
    });
  } catch (error) {
    log("warn", "push_click_failed", {
      subscriptionId,
      error: errorMessage(error)
    });
  }
}
