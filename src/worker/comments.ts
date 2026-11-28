import { MAX_RENDER_NODES } from "../shared/config";
import { etagFor } from "../shared/crypto";
import { RENDER_VERSION, SANITIZER_VERSION } from "../shared/version";
import type { AlgoliaItem } from "../shared/hn";
import { sanitizeHtml } from "../shared/sanitize";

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
        parentId,
        author: node.author ?? null,
        createdAt: node.created_at_i ?? 0,
        text: deleted ? "" : sanitizeHtml(node.text ?? ""),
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

export interface PublicComment {
  id: number;
  parentId: number | null;
  author: string | null;
  createdAt: number;
  text: string;
  deleted: boolean;
}

export function serializeComment(comment: CommentNode): PublicComment {
  return {
    id: comment.id,
    parentId: comment.parentId,
    author: comment.author,
    createdAt: comment.createdAt,
    text: comment.text,
    deleted: comment.deleted
  };
}

export function flattenComments(comments: CommentTree): CommentNode[] {
  const output: CommentNode[] = [];

  function visit(nodes: CommentNode[]): void {
    for (const node of nodes) {
      output.push(node);
      visit(node.children);
    }
  }

  visit(comments.nodes);
  return output;
}

export function lastCommentId(comments: CommentTree): number {
  return flattenComments(comments).reduce((max, comment) => Math.max(max, comment.id), 0);
}

export function lastCommentCreatedAt(comments: CommentTree): number {
  return flattenComments(comments).reduce((max, comment) => Math.max(max, comment.createdAt), 0);
}

export async function commentsEtag(id: number, comments: CommentTree): Promise<string> {
  return etagFor(
    `${RENDER_VERSION}:${SANITIZER_VERSION}:comments:${id}:${JSON.stringify(
      flattenComments(comments).map(serializeComment)
    )}`
  );
}
