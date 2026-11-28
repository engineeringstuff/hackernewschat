export interface Preferences {
  replies: boolean;
  storyReplies: boolean;
  pushSnippets: boolean;
  mutes: string[];
}

export const DEFAULT_PREFERENCES: Preferences = {
  replies: true,
  storyReplies: false,
  pushSnippets: false,
  mutes: []
};

const MAX_MUTES = 500;
const MAX_AUTHOR_LENGTH = 32;

export function normaliseMuteAuthor(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const author = value.trim();
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(author)) {
    return null;
  }
  return author.slice(0, MAX_AUTHOR_LENGTH);
}

function normaliseMutes(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [
    ...new Set(value.map(normaliseMuteAuthor).filter((author): author is string => author !== null))
  ].slice(0, MAX_MUTES);
}

export function parsePreferences(json: string | null | undefined): Preferences {
  if (!json) {
    return { ...DEFAULT_PREFERENCES, mutes: [] };
  }

  try {
    const parsed = JSON.parse(json) as Partial<Preferences>;
    return {
      replies: parsed.replies ?? DEFAULT_PREFERENCES.replies,
      storyReplies: parsed.storyReplies ?? DEFAULT_PREFERENCES.storyReplies,
      pushSnippets: parsed.pushSnippets ?? DEFAULT_PREFERENCES.pushSnippets,
      mutes: normaliseMutes(parsed.mutes)
    };
  } catch {
    return { ...DEFAULT_PREFERENCES, mutes: [] };
  }
}

export function serialisePreferences(preferences: Preferences): string {
  return JSON.stringify(preferences);
}
