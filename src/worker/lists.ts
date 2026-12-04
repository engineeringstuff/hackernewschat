import { LIST_FETCH_CONCURRENCY, LIST_REFRESH_DEADLINE_MS } from "../shared/config";
import { sha256Hex } from "../shared/crypto";
import type { Env } from "../shared/env";
import {
  fetchAskStories,
  fetchItem,
  fetchNewStories,
  fetchShowStories,
  fetchTopStories
} from "../shared/hn";
import { FetchBudget } from "../shared/http";
import { LIST_NAMES, MAX_LIST_ITEMS } from "../shared/lists";
import type { ListName, ListSnapshot, StorySummary } from "../shared/lists";
import { errorMessage, log } from "../shared/log";

export type { ListName } from "../shared/lists";

type ItemPromise = ReturnType<typeof fetchItem>;
type ItemLoader = (id: number) => ItemPromise;

const LIST_FETCHERS: Record<ListName, (env: Env) => Promise<number[]>> = {
  topstories: fetchTopStories,
  newest: fetchNewStories,
  askstories: fetchAskStories,
  showstories: fetchShowStories
};

async function fetchListIds(env: Env, name: ListName): Promise<number[]> {
  return LIST_FETCHERS[name](env);
}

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
  deadline: number,
  loadItem: ItemLoader
): Promise<ListSnapshot> {
  const ids = (await fetchListIds(env, name)).slice(0, limit);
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
          return toSummary(await loadItem(id));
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
  names: readonly ListName[] = LIST_NAMES,
  onSnapshot?: (name: ListName, snapshot: ListSnapshot) => Promise<void> | void
): Promise<Record<ListName, number>> {
  const counts = Object.fromEntries(LIST_NAMES.map((name) => [name, 0])) as Record<
    ListName,
    number
  >;
  const itemCache = new Map<number, ItemPromise>();
  const loadItem: ItemLoader = (id) => {
    let item = itemCache.get(id);
    if (!item) {
      item = fetchItem(env, id);
      itemCache.set(id, item);
    }
    return item;
  };

  for (const name of names) {
    try {
      const snapshot = await buildListSnapshot(
        env,
        name,
        limit,
        Date.now() + LIST_REFRESH_DEADLINE_MS,
        loadItem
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
