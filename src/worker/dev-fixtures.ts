import type { AlgoliaItem, HnItem } from "../shared/hn";

export const DEV_ITEM_ID = 4242;

export const devTree: AlgoliaItem = {
  id: DEV_ITEM_ID,
  type: "story",
  created_at_i: Math.floor(Date.now() / 1000) - 3600,
  author: "demo_alice",
  title: "Ask Hack and Chat: what are you building this week?",
  children: [
    {
      id: 4243,
      type: "comment",
      created_at_i: Math.floor(Date.now() / 1000) - 1800,
      author: "demo_bob",
      parent_id: DEV_ITEM_ID,
      story_id: DEV_ITEM_ID,
      text: "<p>I am building a small Postgres-backed side project and learning to keep the stack boring.</p>",
      children: [
        {
          id: 4244,
          type: "comment",
          created_at_i: Math.floor(Date.now() / 1000) - 900,
          author: "demo_carol",
          parent_id: 4243,
          story_id: DEV_ITEM_ID,
          text: "<p>This is the part I keep coming back to: boring infrastructure, interesting product.</p>",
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
  title: "Ask Hack and Chat: what are you building this week?",
  score: 128,
  descendants: 2,
  time: Math.floor(Date.now() / 1000) - 3600
};
