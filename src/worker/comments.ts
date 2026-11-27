import { MAX_RENDER_NODES } from "../shared/config";
import type { AlgoliaItem } from "../shared/hn";
import { sanitiseHtml } from "../shared/sanitise";

export interface CommentNode {
  id: number;
  parentId: number | null;
  author: string | null;
  createdAt: number;
  text: string;
  deleted: boolean;
  children: CommentNode[];
}

export interface CommentTree {
  nodes: CommentNode[];
  total: number;
  truncated: boolean;
}

export function buildCommentTree(item: AlgoliaItem, maxNodes = MAX_RENDER_NODES): CommentTree {
  const roots = item.type === "story" ? (item.children ?? []) : [item];
  const rootParentId = item.type === "story" ? item.id : (item.parent_id ?? null);
  const nodes: CommentNode[] = [];
  let total = 0;
  let truncated = false;

  function visit(node: AlgoliaItem, parentId: number | null): CommentNode[] {
    if (total >= maxNodes) {
      truncated = true;
      return [];
    }

    let current: CommentNode | null = null;

    if (!node.dead) {
      total += 1;
      const deleted = Boolean(node.deleted);
      current = {
        id: node.id,
        parentId: node.parent_id ?? parentId,
        author: node.author ?? null,
        createdAt: node.created_at_i ?? 0,
        text: deleted ? "" : sanitiseHtml(node.text ?? ""),
        deleted,
        children: []
      };
    }

    const children: CommentNode[] = [];

    for (const child of node.children ?? []) {
      if (truncated) {
        break;
      }

      children.push(...visit(child, current ? current.id : parentId));
    }

    if (!current) {
      return children;
    }

    current.children = children;
    return [current];
  }

  for (const root of roots) {
    if (truncated) {
      break;
    }

    nodes.push(...visit(root, rootParentId));
  }

  return {
    nodes,
    total,
    truncated
  };
}
