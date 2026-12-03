import { LIST_FETCH_CONCURRENCY, LIST_REFRESH_DEADLINE_MS } from "../shared/config";
import { sha256Hex } from "../shared/crypto";
import type { Env } from "../shared/env";
import { fetchItem, fetchNewStories, fetchTopStories } from "../shared/hn";
import { FetchBudget } from "../shared/http";
import { MAX_LIST_ITEMS } from "../shared/lists";
import type { ListSnapshot, StorySummary } from "../shared/lists";
import { errorMessage, log } from "../shared/log";

export type ListName = "topstories" | "newest";

function toSummary(item: Awaited<ReturnType<typeof fetchItem>>): StorySummary | null {
  if (!item || !item.title || item.dead || item.deleted) {
    return null;
  }

  if (item.type === "comment" || item.type === "pollopt") {
    return null;
  }

  return {
    id: item.id,
    title: item.title,
    url: item.url,
    by: item.by,
    score: item.score,
    time: item.time,
    descendants: item.descendants
  };
}

async function buildListSnapshot(
  env: Env,
  name: ListName,
  limit: number,
  deadline: number
): Promise<ListSnapshot> {
  const ids = (name === "newest" ? await fetchNewStories(env) : await fetchTopStories(env)).slice(
    0,
    limit
  );
  const budget = new FetchBudget(limit + 2);
  const items: StorySummary[] = [];

  for (let index = 0; index < ids.length; index += LIST_FETCH_CONCURRENCY) {
    if (Date.now() >= deadline) {
      log("warn", "list_snapshot_deadline", {
        name,
        fetched: items.length
      });
      break;
    }

    const wave = ids.slice(index, index + LIST_FETCH_CONCURRENCY);
    const summaries = await Promise.all(
      wave.map(async (id) => {
        if (!budget.tryConsume()) {
          return null;
        }

        try {
          return toSummary(await fetchItem(env, id));
        } catch {
          return null;
        }
      })
    );

    for (const summary of summaries) {
      if (summary) {
        items.push(summary);
      }
    }
  }

  return {
    generatedAt: Math.floor(Date.now() / 1000),
    items
  };
}

export async function refreshListSnapshots(
  env: Env,
  limit = MAX_LIST_ITEMS,
  names: readonly ListName[] = ["topstories", "newest"],
  onSnapshot?: (name: ListName, snapshot: ListSnapshot) => Promise<void> | void
): Promise<Record<ListName, number>> {
  const counts: Record<ListName, number> = {
    topstories: 0,
    newest: 0
  };

  for (const name of names) {
    try {
      const snapshot = await buildListSnapshot(
        env,
        name,
        limit,
        Date.now() + LIST_REFRESH_DEADLINE_MS
      );
      if (snapshot.items.length === 0) {
        continue;
      }

      const hash = await sha256Hex(JSON.stringify(snapshot.items));
      const key = `lists/${name}.json`;
      const existing = await env.LISTS.head(key);

      if (existing?.customMetadata?.hash !== hash) {
        await env.LISTS.put(key, JSON.stringify(snapshot), {
          httpMetadata: {
            contentType: "application/json; charset=utf-8"
          },
          customMetadata: {
            hash
          }
        });
      }

      counts[name] = snapshot.items.length;

      try {
        await onSnapshot?.(name, snapshot);
      } catch (error) {
        log("error", "list_snapshot_callback_failed", {
          name,
          error: errorMessage(error)
        });
      }
    } catch (error) {
      log("error", "list_snapshot_failed", {
        name,
        error: errorMessage(error)
      });
    }
  }

  return counts;
}
