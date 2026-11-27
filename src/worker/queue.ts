import type { Env } from "../shared/env";
import { errorMessage, log } from "../shared/log";
import type { PushMessage } from "../shared/queue";

export async function handleQueue(
  batch: MessageBatch<PushMessage>,
  _env: Env,
  _ctx: ExecutionContext
): Promise<void> {
  for (const message of batch.messages) {
    try {
      log("info", "push_message_received", {
        notificationId: message.body.notificationId,
        username: message.body.username
      });
      message.ack();
    } catch (error) {
      log("error", "push_message_failed", {
        error: errorMessage(error)
      });
      message.retry();
    }
  }
}
