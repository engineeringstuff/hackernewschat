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
      mutes: Array.isArray(parsed.mutes)
        ? parsed.mutes.filter((mute): mute is string => typeof mute === "string")
        : []
    };
  } catch {
    return { ...DEFAULT_PREFERENCES, mutes: [] };
  }
}

export function serialisePreferences(preferences: Preferences): string {
  return JSON.stringify(preferences);
}
