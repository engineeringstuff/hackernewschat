import { describe, expect, it } from "vitest";
import { parsePreferences } from "../src/shared/prefs";
import { TOPICS } from "../src/shared/topics";
import { renderSettingsPage, TOPIC_GROUPS } from "../src/worker/settings";

function page(options: {
  verified: boolean;
  pushSubscribed: boolean;
  publicKey?: string;
  topics?: Array<{ id: string; label: string; subscribed: boolean }>;
  topicsEnabled?: boolean;
}): string {
  return renderSettingsPage({
    username: "alice",
    verified: options.verified,
    prefs: parsePreferences("{}"),
    devices: [],
    watches: [],
    unread: 0,
    csrfToken: "csrf",
    pushPublicKey: options.publicKey,
    pushSubscribed: options.pushSubscribed,
    topics: options.topics,
    topicsEnabled: options.topicsEnabled
  });
}

describe("settings push controls", () => {
  it("renders enable/disable state for a verified device", () => {
    const enabled = page({
      verified: true,
      pushSubscribed: true,
      publicKey: "public-key"
    });
    expect(enabled).toContain('id="push-toggle"');
    expect(enabled).toContain("Disable push");
    expect(enabled).toContain('data-public-key="public-key"');
    expect(enabled).toContain('data-subscribed="true"');

    const disabled = page({
      verified: true,
      pushSubscribed: false,
      publicKey: "public-key"
    });
    expect(disabled).toContain("Enable push");
    expect(disabled).toContain('data-subscribed="false"');
  });

  it("asks unverified users to verify and hides the toggle without configuration", () => {
    const unverified = page({ verified: false, pushSubscribed: false, publicKey: "public-key" });
    expect(unverified).toContain("Verify your profile");
    expect(unverified).not.toContain('id="push-toggle"');

    const unconfigured = page({ verified: true, pushSubscribed: false });
    expect(unconfigured).toContain("Push is not configured on this deployment.");
    expect(unconfigured).not.toContain('id="push-toggle"');
  });

  it("groups every taxonomy topic exactly once", () => {
    const ids = TOPIC_GROUPS.flatMap((group) => group.ids);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(TOPICS.map((topic) => topic.id).sort());
  });

  it("puts unknown topics in the More group", () => {
    const html = page({
      verified: true,
      pushSubscribed: false,
      topics: [{ id: "future", label: "Future", subscribed: false }],
      topicsEnabled: true
    });
    expect(html).toContain("<legend>More</legend>");
    expect(html).toContain("Future");
  });

  it("renders topic subscriptions for verified users", () => {
    const html = page({
      verified: true,
      pushSubscribed: false,
      topicsEnabled: true,
      topics: [
        { id: "ai", label: "AI", subscribed: true },
        { id: "security", label: "Security", subscribed: false },
        { id: "science", label: "Science", subscribed: false },
        { id: "startups", label: "Startups", subscribed: false }
      ]
    });

    expect(html).toContain('id="topic-subscriptions"');
    expect(html).toContain('name="topic"');
    expect(html).toContain('value="ai"');
    expect(html).toContain("Security");
    expect(html).toContain('action="/settings/topics"');
    expect(html).toContain('href="/topics/stats"');
    expect(html).toContain('href="/topics"');
    expect(html).toContain("<legend>Technology</legend>");
    expect(html).toContain("<legend>Science &amp; Space</legend>");
    expect(html).toContain("<legend>Business &amp; Policy</legend>");
  });
});
