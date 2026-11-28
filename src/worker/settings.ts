import { html, raw } from "hono/html";
import type { Preferences } from "../shared/prefs";
import { relativeTime } from "../shared/time";
import { documentShell } from "./render";

export interface SettingsDevice {
  deviceId: string;
  label: string | null;
  createdAt: number;
  lastSeenAt: number | null;
  current: boolean;
}

export interface SettingsPageOptions {
  username: string;
  verified: boolean;
  prefs: Preferences;
  devices: SettingsDevice[];
  unread: number;
  csrfToken: string;
}

function checkbox(name: string, label: string, checked: boolean): string {
  return html`<label class="checkbox-row">
    <input type="checkbox" name="${name}" ${checked ? raw(" checked") : ""} />
    <span>${label}</span>
  </label>`.toString();
}

export function renderSettingsPage(options: SettingsPageOptions): string {
  const devices = options.devices
    .map(
      (device) =>
        html`<li class="device-row">
          <div>
            <strong>${device.label || "Unnamed device"}</strong>
            ${device.current ? html`<span class="dismissed-badge">This device</span>` : ""}
            <div class="muted">
              Added ${relativeTime(device.createdAt)}
              ${device.lastSeenAt ? ` · last seen ${relativeTime(device.lastSeenAt)}` : ""}
            </div>
          </div>
          <button
            type="button"
            class="text-button"
            data-revoke-device="${device.deviceId}"
            aria-label="Revoke ${device.label || "unnamed device"}"
          >
            Revoke
          </button>
        </li>`
    )
    .join("");

  const body = html`<section class="page-heading">
      <p class="eyebrow">Account</p>
      <h1>Settings</h1>
      <p class="muted">
        Signed in as <strong>${options.username}</strong>.
        ${options.verified ? "Profile verified." : html`<a href="/claim">Verify your profile</a> for push access.`}
        ${options.unread} unread ${options.unread === 1 ? "reply" : "replies"}.
      </p>
    </section>
    <section class="settings-section">
      <h2>Notifications</h2>
      <form id="settings-prefs" class="stack-form">
        <input type="hidden" name="csrf" value="${options.csrfToken}" />
        ${raw(checkbox("replies", "Notify me about replies to my comments", options.prefs.replies))}
        ${raw(
          checkbox(
            "storyReplies",
            "Notify me about top-level comments on my stories",
            options.prefs.storyReplies
          )
        )}
        ${raw(
          checkbox(
            "pushSnippets",
            "Include a snippet in push notifications (M2)",
            options.prefs.pushSnippets
          )
        )}
        <label for="settings-mutes">Muted authors, one per line</label>
        <textarea id="settings-mutes" name="mutes" rows="4">
${options.prefs.mutes.join("\n")}</textarea>
        <button type="submit">Save preferences</button>
      </form>
      <p id="settings-prefs-status" class="muted" role="status" aria-live="polite"></p>
    </section>
    <section class="settings-section">
      <h2>Devices</h2>
      ${
        options.devices.length > 0
          ? html`<ul class="device-list">
              ${raw(devices)}
            </ul>`
          : html`<p class="muted">No devices.</p>`
      }
      <button type="button" id="revoke-all-devices" class="text-button">Log out all devices</button>
      <p class="muted">
        Logging out ends sessions on every device but keeps your verified claim and inbox.
        Unverified claims with no active device expire after 7 days.
      </p>
    </section>
    <section class="settings-section">
      <h2>Your data</h2>
      <p>
        <a class="button-link secondary" href="/api/account/export">Export my data</a>
      </p>
      <form id="purge-account" class="stack-form">
        <input type="hidden" name="csrf" value="${options.csrfToken}" />
        <p class="muted">
          Permanently delete the claim, devices, inbox, preferences, and notification state.
        </p>
        <button type="submit" class="danger-button">Delete my account</button>
      </form>
      <p id="settings-data-status" class="muted" role="status" aria-live="polite"></p>
    </section>`.toString();

  return documentShell({
    title: "Settings | hackernewschat",
    body,
    currentPath: "/settings",
    noindex: true
  });
}
