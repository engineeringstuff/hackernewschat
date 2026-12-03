import { html, raw } from "hono/html";
import type { Env } from "../../shared/env";
import { SITE_NAME } from "../../shared/site";
import {
  TOPICS,
  TOPIC_MODEL,
  loadTopicConfig,
  topicBadgeThreshold,
  topicNotifyThreshold
} from "../../shared/topics";
import { cacheKey, cachedJson } from "../cache";
import { documentShell } from "../render";

export interface TopicStat {
  id: string;
  label: string;
  subscribers: number;
  scored: number;
  badgeMatches: number;
  notifyMatches: number;
}

export interface TopicStats {
  topics: TopicStat[];
  digests: number;
  digestItems: number;
  pushStates: Array<{ state: string; count: number }>;
  clicks: Array<{ kind: string; count: number }>;
}

async function computeTopicStats(env: Env): Promise<TopicStats> {
  const config = loadTopicConfig(env);
  const now = Math.floor(Date.now() / 1000);
  const topicConfig = JSON.stringify(
    TOPICS.map((topic) => ({
      id: topic.id,
      revision: topic.revision,
      model: TOPIC_MODEL,
      badgeThreshold: topicBadgeThreshold(topic, config),
      notifyThreshold: topicNotifyThreshold(topic, config)
    }))
  );

  const [subscriptions, scores, pushStates, digests, digestItems, clicks] = await Promise.all([
    env.DB.prepare(
      "SELECT topic_id, COUNT(*) AS n FROM topic_subscriptions GROUP BY topic_id"
    ).all<{ topic_id: string; n: number }>(),
    env.DB.prepare(
      `SELECT s.topic_id,
              COUNT(*) AS scored,
              SUM(CASE WHEN s.score >= json_extract(t.value, '$.badgeThreshold') THEN 1 ELSE 0 END)
                AS badge_matches,
              SUM(CASE WHEN s.score >= json_extract(t.value, '$.notifyThreshold') THEN 1 ELSE 0 END)
                AS notify_matches
         FROM story_topic_scores s
         JOIN json_each(?) t
           ON json_extract(t.value, '$.id') = s.topic_id
          AND json_extract(t.value, '$.revision') = s.topic_revision
          AND json_extract(t.value, '$.model') = s.model
        WHERE s.classified_at >= ?
        GROUP BY s.topic_id`
    )
      .bind(topicConfig, now - 30 * 86_400)
      .all<{
        topic_id: string;
        scored: number;
        badge_matches: number;
        notify_matches: number;
      }>(),
    env.DB.prepare(
      "SELECT push_state AS state, COUNT(*) AS n FROM topic_digests GROUP BY push_state ORDER BY push_state"
    ).all<{ state: string; n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM topic_digests").first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM topic_digest_items").first<{ n: number }>(),
    env.DB.prepare("SELECT kind, COUNT(*) AS n FROM push_clicks GROUP BY kind ORDER BY kind").all<{
      kind: string;
      n: number;
    }>()
  ]);

  const subscribers = new Map(
    (subscriptions.results ?? []).map((row) => [row.topic_id, row.n] as const)
  );
  const scoreStats = new Map(
    (scores.results ?? []).map(
      (row) =>
        [
          row.topic_id,
          {
            scored: row.scored,
            badgeMatches: row.badge_matches ?? 0,
            notifyMatches: row.notify_matches ?? 0
          }
        ] as const
    )
  );

  return {
    topics: TOPICS.map((topic) => {
      const score = scoreStats.get(topic.id);
      return {
        id: topic.id,
        label: topic.label,
        subscribers: subscribers.get(topic.id) ?? 0,
        scored: score?.scored ?? 0,
        badgeMatches: score?.badgeMatches ?? 0,
        notifyMatches: score?.notifyMatches ?? 0
      };
    }),
    digests: digests?.n ?? 0,
    digestItems: digestItems?.n ?? 0,
    pushStates: (pushStates.results ?? []).map((row) => ({ state: row.state, count: row.n })),
    clicks: (clicks.results ?? []).map((row) => ({ kind: row.kind, count: row.n }))
  };
}

export async function loadTopicStats(env: Env): Promise<TopicStats> {
  const stats = await cachedJson<TopicStats | null>(
    cacheKey(env.ENVIRONMENT, "topic-stats"),
    60,
    () => computeTopicStats(env)
  );
  return stats ?? (await computeTopicStats(env));
}

export interface TopicStatsPageOptions {
  stats: TopicStats;
  siteOrigin: string;
  currentPath?: string;
}

export function renderTopicStatsPage(options: TopicStatsPageOptions): string {
  const topicRows = options.stats.topics
    .map((topic) =>
      html`<tr>
        <th scope="row"><a href="/topic/${topic.id}">${topic.label}</a></th>
        <td>${topic.subscribers}</td>
        <td>${topic.scored}</td>
        <td>${topic.badgeMatches}</td>
        <td>${topic.notifyMatches}</td>
      </tr>`.toString()
    )
    .join("");
  const pushRows = options.stats.pushStates
    .map((row) =>
      html`<tr>
        <th scope="row">${row.state}</th>
        <td>${row.count}</td>
      </tr>`.toString()
    )
    .join("");
  const clickRows = options.stats.clicks
    .map((row) =>
      html`<tr>
        <th scope="row">${row.kind}</th>
        <td>${row.count}</td>
      </tr>`.toString()
    )
    .join("");

  const body = html`<div class="topic-page">
    <section class="page-heading">
      <p class="eyebrow">Read-only</p>
      <h1>Topic stats</h1>
      <p class="muted">
        Aggregate topic metrics. No usernames are shown and nothing here is editable.
      </p>
    </section>
    <table class="stats-table">
      <caption>
        Topic coverage
      </caption>
      <thead>
        <tr>
          <th scope="col">Topic</th>
          <th scope="col">Subscribers</th>
          <th scope="col">Scored</th>
          <th scope="col">Badge matches</th>
          <th scope="col">Notify matches</th>
        </tr>
      </thead>
      <tbody>
        ${raw(topicRows)}
      </tbody>
    </table>
    <p class="muted">
      ${options.stats.digests} digests · ${options.stats.digestItems} digest items delivered or
      queued.
    </p>
    <table class="stats-table">
      <caption>
        Digest push states
      </caption>
      <thead>
        <tr>
          <th scope="col">State</th>
          <th scope="col">Count</th>
        </tr>
      </thead>
      <tbody>
        ${raw(pushRows || `<tr><td colspan="2">No digests yet.</td></tr>`)}
      </tbody>
    </table>
    <table class="stats-table">
      <caption>
        Push clicks
      </caption>
      <thead>
        <tr>
          <th scope="col">Kind</th>
          <th scope="col">Count</th>
        </tr>
      </thead>
      <tbody>
        ${raw(clickRows || `<tr><td colspan="2">No clicks yet.</td></tr>`)}
      </tbody>
    </table>
    <p class="muted">
      <a href="/settings#topic-subscriptions">Manage topic subscriptions</a> ·
      <a href="/topics">Browse topics</a>
    </p>
  </div>`.toString();

  return documentShell({
    title: `Topic stats | ${SITE_NAME}`,
    description: "Read-only aggregate topic metrics.",
    body,
    currentPath: options.currentPath ?? "/topics/stats",
    noindex: true,
    topicsEnabled: true,
    siteOrigin: options.siteOrigin
  });
}
