import { describe, expect, it } from "vitest";
import type { AlgoliaItem, HnItem } from "../src/shared/hn";
import { buildCommentTree } from "../src/worker/comments";
import { renderItemPage } from "../src/worker/render";

function comment(id: number, parentId: number, overrides: Partial<AlgoliaItem> = {}): AlgoliaItem {
  return {
    id,
    type: "comment",
    author: `user${id}`,
    created_at_i: 1,
    parent_id: parentId,
    story_id: 1,
    text: `<p>comment ${id}</p>`,
    children: [],
    ...overrides
  };
}

function story(children: AlgoliaItem[]): AlgoliaItem {
  return {
    id: 1,
    type: "story",
    author: "pg",
    created_at_i: 1,
    title: "Story",
    children
  };
}

const storyItem: HnItem = {
  id: 1,
  type: "story",
  by: "pg",
  title: "Story",
  score: 10,
  descendants: 10,
  time: 1
};

describe("buildCommentTree", () => {
  it("keeps live replies beneath a dead comment", () => {
    const tree = buildCommentTree(
      story([
        comment(2, 1, {
          dead: true,
          children: [comment(3, 2)]
        })
      ])
    );

    expect(tree.nodes).toHaveLength(1);
    expect(tree.nodes[0]?.id).toBe(3);
    expect(tree.total).toBe(1);
    expect(tree.truncated).toBe(false);
  });

  it("marks deleted comments with a tombstone and empty text", () => {
    const tree = buildCommentTree(story([comment(2, 1, { deleted: true })]));

    expect(tree.nodes[0]?.deleted).toBe(true);
    expect(tree.nodes[0]?.text).toBe("");
  });

  it("stops at the render cap", () => {
    const tree = buildCommentTree(story([comment(2, 1), comment(3, 1), comment(4, 1)]), 2);

    expect(tree.total).toBe(2);
    expect(tree.truncated).toBe(true);
  });
});

describe("renderItemPage", () => {
  it("shows the not-indexed notice only for story pages", () => {
    const storyTree = story([]);
    const storyHtml = renderItemPage({
      id: 1,
      story: storyItem,
      tree: storyTree,
      storyId: 1,
      comments: buildCommentTree(storyTree),
      currentPath: "/item"
    });

    expect(storyHtml).toContain("10 comments are not loaded here.");

    const commentTree = comment(2, 1);
    const commentHtml = renderItemPage({
      id: 2,
      story: storyItem,
      tree: commentTree,
      storyId: 1,
      comments: buildCommentTree(commentTree),
      currentPath: "/item"
    });

    expect(commentHtml).not.toContain("not loaded here");
  });

  it("caps deep nesting with a continue-thread link", () => {
    let root = comment(10, 1);
    for (let index = 0; index < 7; index += 1) {
      root = comment(20 + index, 1, { children: [root] });
    }

    const deepTree = buildCommentTree({ ...story([]), children: [root] });
    const html = renderItemPage({
      id: 1,
      story: storyItem,
      tree: story([]),
      storyId: 1,
      comments: deepTree,
      currentPath: "/item"
    });

    expect(html).toContain("Continue this thread");
  });

  it("does not label capped comments as unindexed", () => {
    const capped = buildCommentTree(story([comment(2, 1), comment(3, 1), comment(4, 1)]), 1);

    const html = renderItemPage({
      id: 1,
      story: storyItem,
      tree: story([]),
      storyId: 1,
      comments: capped,
      currentPath: "/item"
    });

    expect(html).toContain("too large to render fully");
    expect(html).not.toContain("not loaded here");
  });
});
