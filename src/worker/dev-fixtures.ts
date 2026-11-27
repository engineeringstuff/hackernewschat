import type { AlgoliaItem, HnItem } from "../shared/hn";

export const DEV_ITEM_ID = 4242;

export const devTree: AlgoliaItem = {
  id: DEV_ITEM_ID,
  type: "story",
  created_at_i: 1,
  author: "pg",
  title: "Fixture story",
  children: [
    {
      id: 4243,
      type: "comment",
      created_at_i: 2,
      author: "dang",
      parent_id: DEV_ITEM_ID,
      story_id: DEV_ITEM_ID,
      text: '<p>Fixture comment with a <a href="https://example.com">link</a>.</p>',
      children: [
        {
          id: 4244,
          type: "comment",
          created_at_i: 3,
          author: "sama",
          parent_id: 4243,
          story_id: DEV_ITEM_ID,
          text: "<p>Nested fixture reply.</p>",
          children: []
        }
      ]
    }
  ]
};

export const devStory: HnItem = {
  id: DEV_ITEM_ID,
  type: "story",
  by: "pg",
  title: "Fixture story",
  score: 1,
  descendants: 2,
  time: 1,
  url: "https://example.com/fixture"
};
