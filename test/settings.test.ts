import { describe, expect, it } from "vitest";
import { parsePreferences } from "../src/shared/prefs";
import { renderSettingsPage } from "../src/worker/settings";

function page(options: { verified: boolean; pushSubscribed: boolean; publicKey?: string }): string {
  return renderSettingsPage({
    username: "alice",
    verified: options.verified,
    prefs: parsePreferences("{}"),
    devices: [],
    watches: [],
    unread: 0,
    csrfToken: "csrf",
    pushPublicKey: options.publicKey,
    pushSubscribed: options.pushSubscribed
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
});
