import {
  TOPIC_MODEL,
  topicBadgeThreshold,
  type TopicBadge,
  type TopicConfig,
  type TopicDefinition
} from "../../shared/topics";

export interface TopicScoreRow {
  story_id: number;
  topic_id: string;
  score: number;
  topic_revision: string;
  model: string;
}

export function badgesForScores(
  rows: readonly TopicScoreRow[],
  topics: readonly TopicDefinition[],
  config: Pick<TopicConfig, "badgeThreshold">
): Map<number, TopicBadge[]> {
  const badgeConfig = { badgeThreshold: config.badgeThreshold };
  const byId = new Map(topics.map((topic) => [topic.id, topic]));
  const grouped = new Map<number, { score: number; topic: TopicDefinition }[]>();

  for (const row of rows) {
    const topic = byId.get(row.topic_id);
    if (
      !topic ||
      row.topic_revision !== topic.revision ||
      row.model !== TOPIC_MODEL ||
      row.score < topicBadgeThreshold(topic, badgeConfig)
    ) {
      continue;
    }
    const list = grouped.get(row.story_id) ?? [];
    list.push({ score: row.score, topic });
    grouped.set(row.story_id, list);
  }

  const result = new Map<number, TopicBadge[]>();
  for (const [storyId, list] of grouped) {
    const seen = new Set<string>();
    const badges: TopicBadge[] = [];
    for (const { topic, score } of list.sort(
      (left, right) => right.score - left.score || left.topic.id.localeCompare(right.topic.id)
    )) {
      if (seen.has(topic.id)) {
        continue;
      }
      seen.add(topic.id);
      badges.push({ id: topic.id, label: topic.label, score });
    }
    if (badges.length > 0) {
      result.set(storyId, badges);
    }
  }

  return result;
}
