export const PAGE_SIZE = 30;
export const MAX_LIST_ITEMS = 500;
export const MAX_PAGE = Math.ceil(MAX_LIST_ITEMS / PAGE_SIZE);

export const LIST_NAMES = ["topstories", "newest", "askstories", "showstories"] as const;
export type ListName = (typeof LIST_NAMES)[number];

export interface StorySummary {
  id: number;
  title: string;
  url?: string;
  by?: string;
  score?: number;
  time?: number;
  descendants?: number;
}

export interface ListSnapshot {
  generatedAt: number;
  items: StorySummary[];
}
