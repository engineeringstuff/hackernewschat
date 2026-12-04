import {
  HN_RETRY_BACKOFF_MS,
  HN_FETCH_RETRIES,
  HN_FETCH_TIMEOUT_MS,
  MAX_TREE_BYTES
} from "./config";
import type { Env } from "./env";
import { fetchText, ResponseTooLargeError } from "./http";

export class TreeTooLargeError extends Error {
  readonly id: number;

  constructor(id: number) {
    super(`Algolia tree ${id} exceeds the ${MAX_TREE_BYTES}-byte limit`);
    this.name = "TreeTooLargeError";
    this.id = id;
  }
}

export interface HnItem {
  id: number;
  by?: string;
  type?: string;
  time?: number;
  text?: string;
  dead?: boolean;
  deleted?: boolean;
  parent?: number;
  kids?: number[];
  descendants?: number;
  score?: number;
  title?: string;
  url?: string;
  parts?: number[];
}

export interface HnUser {
  id: string;
  created: number;
  karma: number;
  about?: string;
  submitted?: number[];
}

export interface AlgoliaItem {
  id: number;
  created_at_i: number;
  type: string;
  author: string | null;
  title?: string | null;
  url?: string | null;
  text?: string | null;
  points?: number | null;
  parent_id?: number | null;
  story_id?: number | null;
  dead?: boolean;
  deleted?: boolean;
  children?: AlgoliaItem[];
}

export interface AlgoliaCommentHit {
  objectID: string;
  parent_id: number | null;
  story_id: number | null;
  author: string | null;
  created_at_i: number;
  story_title: string | null;
  comment_text?: string | null;
}

export interface AlgoliaSearchResponse<T> {
  hits: T[];
  nbHits: number;
  page: number;
  nbPages: number;
  hitsPerPage: number;
}

export interface AlgoliaStoryHit {
  objectID: string;
  author: string | null;
  created_at_i: number;
  title: string | null;
}

export interface CommentSearchOptions {
  since: number;
  until: number;
  page?: number;
  hitsPerPage?: number;
  includeCommentText?: boolean;
}

const FETCH_OPTIONS = {
  timeoutMs: HN_FETCH_TIMEOUT_MS,
  retries: HN_FETCH_RETRIES,
  backoffMs: HN_RETRY_BACKOFF_MS
} as const;

function trimBase(value: string): string {
  return value.replace(/\/+$/, "");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((entry) => Number.isSafeInteger(entry));
}

export function firebaseEndpoint(env: Env, path: string): string {
  return `${trimBase(env.FIREBASE_BASE_URL)}/${path.replace(/^\/+/, "")}`;
}

export function algoliaEndpoint(env: Env, path: string): string {
  return `${trimBase(env.ALGOLIA_BASE_URL)}/${path.replace(/^\/+/, "")}`;
}

export async function fetchItem(env: Env, id: number): Promise<HnItem | null> {
  const result = await fetchText(firebaseEndpoint(env, `item/${id}.json`), FETCH_OPTIONS);
  if (!result) {
    return null;
  }

  const data = JSON.parse(result.text) as unknown;
  if (data === null) {
    return null;
  }

  if (!isObject(data) || typeof data.id !== "number") {
    throw new Error("invalid_item_response");
  }

  return data as unknown as HnItem;
}

export async function fetchUser(env: Env, username: string): Promise<HnUser | null> {
  const result = await fetchText(
    firebaseEndpoint(env, `user/${encodeURIComponent(username)}.json`),
    FETCH_OPTIONS
  );
  if (!result) {
    return null;
  }

  const data = JSON.parse(result.text) as unknown;
  if (data === null) {
    return null;
  }

  if (!isObject(data) || typeof data.id !== "string") {
    throw new Error("invalid_user_response");
  }

  return data as unknown as HnUser;
}

async function fetchStoryIds(
  env: Env,
  path: "topstories" | "newstories" | "askstories" | "showstories"
): Promise<number[]> {
  const result = await fetchText(firebaseEndpoint(env, `${path}.json`), FETCH_OPTIONS);
  if (!result) {
    return [];
  }

  const data = JSON.parse(result.text) as unknown;
  if (!isNumberArray(data)) {
    throw new Error(`invalid_${path}_response`);
  }

  return data;
}

export function fetchTopStories(env: Env): Promise<number[]> {
  return fetchStoryIds(env, "topstories");
}

export function fetchNewStories(env: Env): Promise<number[]> {
  return fetchStoryIds(env, "newstories");
}

export function fetchAskStories(env: Env): Promise<number[]> {
  return fetchStoryIds(env, "askstories");
}

export function fetchShowStories(env: Env): Promise<number[]> {
  return fetchStoryIds(env, "showstories");
}

export async function fetchTree(env: Env, id: number): Promise<AlgoliaItem | null> {
  let result: Awaited<ReturnType<typeof fetchText>>;

  try {
    result = await fetchText(algoliaEndpoint(env, `items/${id}`), {
      ...FETCH_OPTIONS,
      maxBytes: MAX_TREE_BYTES
    });
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      throw new TreeTooLargeError(id);
    }
    throw error;
  }

  if (!result) {
    return null;
  }

  const data = JSON.parse(result.text) as unknown;
  if (!isObject(data) || typeof data.id !== "number") {
    throw new Error("invalid_tree_response");
  }

  const tree = data as unknown as AlgoliaItem;
  return {
    ...tree,
    children: Array.isArray(tree.children) ? tree.children : []
  };
}

export async function searchStoriesByAuthor(
  env: Env,
  username: string
): Promise<AlgoliaStoryHit[]> {
  const params = new URLSearchParams({
    tags: `story,author_${username}`,
    attributesToRetrieve: "objectID,author,created_at_i,title",
    hitsPerPage: "1000",
    page: "0"
  });

  const result = await fetchText(
    `${algoliaEndpoint(env, "search")}?${params.toString()}`,
    FETCH_OPTIONS
  );

  if (!result) {
    return [];
  }

  const data = JSON.parse(result.text) as unknown;
  if (!isObject(data) || !Array.isArray(data.hits)) {
    throw new Error("invalid_story_search_response");
  }

  return data.hits as AlgoliaStoryHit[];
}

export async function searchCommentsByDate(
  env: Env,
  options: CommentSearchOptions
): Promise<AlgoliaSearchResponse<AlgoliaCommentHit>> {
  const params = new URLSearchParams({
    tags: "comment",
    numericFilters: `created_at_i>=${options.since},created_at_i<${options.until}`,
    attributesToRetrieve: `objectID,parent_id,story_id,author,created_at_i,story_title${
      options.includeCommentText ? ",comment_text" : ""
    }`,
    hitsPerPage: String(options.hitsPerPage ?? 1000),
    page: String(options.page ?? 0)
  });

  const result = await fetchText(
    `${algoliaEndpoint(env, "search_by_date")}?${params.toString()}`,
    FETCH_OPTIONS
  );

  if (!result) {
    return {
      hits: [],
      nbHits: 0,
      page: options.page ?? 0,
      nbPages: 0,
      hitsPerPage: options.hitsPerPage ?? 1000
    };
  }

  const data = JSON.parse(result.text) as unknown;
  if (!isObject(data) || !Array.isArray(data.hits)) {
    throw new Error("invalid_comment_search_response");
  }

  return data as unknown as AlgoliaSearchResponse<AlgoliaCommentHit>;
}
