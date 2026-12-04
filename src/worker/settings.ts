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
  pushEnabled: boolean;
}

export interface SettingsWatch {
  storyId: number;
  storyTitle: string | null;
  kind: "watch" | "saved";
  expiresAt: number;
}

export interface SettingsPageOptions {
  username: string;
  verified: boolean;
  prefs: Preferences;
  devices: SettingsDevice[];
  watches: SettingsWatch[];
  unread: number;
  csrfToken: string;
  pushPublicKey?: string;
  pushSubscribed: boolean;
  securityAlerts?: Array<{ kind: string; createdAt: number }>;
  topics?: Array<{ id: string; label: string; subscribed: boolean }>;
  topicsEnabled?: boolean;
}

function checkbox(name: string, label: string, checked: boolean): string {
  return html`<label class="checkbox-row">
    <input type="checkbox" name="${name}" ${checked ? raw(" checked") : ""} />
    <span>${label}</span>
  </label>`.toString();
}

function topicCheckbox(topic: { id: string; label: string; subscribed: boolean }): string {
  return html`<label class="checkbox-row">
    <input
      type="checkbox"
      name="topic"
      value="${topic.id}"
      ${topic.subscribed ? raw(" checked") : ""}
    />
    <span>${topic.label}</span>
  </label>`.toString();
}

export const TOPIC_GROUPS: ReadonlyArray<{ label: string; ids: readonly string[] }> = [
  {
    label: "Technology",
    ids: [
      "ai",
      "programming",
      "open-source",
      "web",
      "databases",
      "linux",
      "hardware",
      "apple",
      "security"
    ]
  },
  { label: "Science & Space", ids: ["science", "space", "climate", "health"] },
  { label: "Business & Policy", ids: ["startups", "policy", "cryptocurrency"] },
  { label: "Culture", ids: ["gaming"] }
];

function topicGroupHtml(topics: SettingsPageOptions["topics"]): string {
  const list = topics ?? [];
  const byId = new Map(list.map((topic) => [topic.id, topic]));
  const used = new Set<string>();
  const groups = TOPIC_GROUPS.map((group) => {
    const entries = group.ids
      .map((id) => byId.get(id))
      .filter((topic): topic is { id: string; label: string; subscribed: boolean } =>
        Boolean(topic)
      );
    for (const topic of entries) {
      used.add(topic.id);
    }
    return { label: group.label, entries };
  }).filter((group) => group.entries.length > 0);

  const rest = list.filter((topic) => !used.has(topic.id));
  if (rest.length > 0) {
    groups.push({ label: "More", entries: rest });
  }

  return groups
    .map((group) =>
      html`<fieldset class="topic-group">
        <legend>${group.label}</legend>
        ${raw(group.entries.map(topicCheckbox).join(""))}
      </fieldset>`.toString()
    )
    .join("");
}

export function renderSettingsPage(options: SettingsPageOptions): string {
  const watching = options.watches.filter((watch) => watch.kind === "watch");
  const saved = options.watches.filter((watch) => watch.kind === "saved");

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
              ${device.pushEnabled ? " · Push subscription on file" : ""}
            </div>
          </div>
          <div class="device-actions">
            ${
              device.pushEnabled
                ? html`<button
                    type="button"
                    class="text-button"
                    data-revoke-push="${device.deviceId}"
                    aria-label="Remove push for ${device.label || "unnamed device"}"
                  >
                    Remove push
                  </button>`
                : ""
            }
            <button
              type="button"
              class="text-button"
              data-revoke-device="${device.deviceId}"
              aria-label="Sign out ${device.label || "unnamed device"}"
            >
              Sign out
            </button>
          </div>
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
            "Include a snippet in push notifications",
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
    ${
      options.verified && options.topicsEnabled
        ? html`<section class="settings-section" id="topic-subscriptions">
            <h2>Topics <span class="beta-badge">Beta</span></h2>
            <p class="muted">
              Get one digest when a story on page 1 matches a topic. Unsubscribe at any time.
            </p>
            ${
              (options.topics ?? []).length > 0
                ? html`<form method="post" action="/settings/topics" class="stack-form">
                    <input type="hidden" name="csrf" value="${options.csrfToken}" />
                    ${raw(topicGroupHtml(options.topics))}
                    <button type="submit">Save topics</button>
                  </form>`
                : html`<p class="muted">No topics are available yet.</p>`
            }
            <p class="muted"><a href="/topics/stats">View topic stats</a></p>
          </section>`
        : ""
    }
    <section class="settings-section">
      <h2>Push notifications</h2>
      <p class="muted">
        Push requires a verified profile. On iPhone and iPad, push works only in the installed app.
        Titles are sent by default; snippets are opt-in above.
      </p>
      <p id="push-ios-install" class="notice" hidden>
        To enable push on iPhone or iPad, add Hack and Chat to your Home Screen: tap Share → Add to
        Home Screen, open the installed app, then return to this page.
      </p>
      ${
        options.verified
          ? options.pushPublicKey
            ? html`<button
                  type="button"
                  id="push-toggle"
                  class="text-button"
                  data-public-key="${options.pushPublicKey}"
                  data-subscribed="${options.pushSubscribed ? "true" : "false"}"
                  aria-describedby="push-status"
                >
                  ${options.pushSubscribed ? "Disable push" : "Enable push"}
                </button>
                <button
                  type="button"
                  id="push-test"
                  class="text-button"
                  ${options.pushSubscribed ? "" : raw(" hidden")}
                >
                  Send test notification
                </button>`
            : html`<p class="muted">Push is not configured on this deployment.</p>`
          : html`<p><a href="/claim">Verify your profile</a> to enable push.</p>`
      }
      <p id="push-status" class="muted" role="status" aria-live="polite"></p>
    </section>
    ${
      options.verified
        ? html`<section class="settings-section" id="watched-threads">
              <h2>Watched threads</h2>
              <p class="muted">
                You get one batched notification when a watched thread has new comments. Watches
                expire after 7 days.
              </p>
              ${
                watching.length > 0
                  ? html`<ul class="device-list">
                      ${watching.map((watch) => {
                        const days = Math.max(
                          1,
                          Math.ceil((watch.expiresAt - Date.now() / 1000) / 86_400)
                        );
                        return html`<li class="device-row">
                          <div>
                            <a href="/item?id=${watch.storyId}"
                              >${watch.storyTitle || `Story ${watch.storyId}`}</a
                            >
                            <div class="muted">
                              Expires in ${days} ${days === 1 ? "day" : "days"}
                            </div>
                          </div>
                          <form method="post" action="/watch/remove">
                            <input type="hidden" name="csrf" value="${options.csrfToken}" />
                            <input type="hidden" name="storyId" value="${watch.storyId}" />
                            <input type="hidden" name="kind" value="watch" />
                            <button type="submit" class="text-button">Stop watching</button>
                          </form>
                        </li>`;
                      })}
                    </ul>`
                  : html`<p class="muted">
                      You are not watching any threads. Use “Watch thread” on a story page.
                    </p>`
              }
            </section>
            <section class="settings-section" id="saved-threads">
              <h2>Saved for later</h2>
              <p class="muted">
                Saved stories stay in this list until you remove them and do not send notifications.
              </p>
              ${
                saved.length > 0
                  ? html`<ul class="device-list">
                      ${saved.map(
                        (item) =>
                          html`<li class="device-row">
                            <div>
                              <a href="/item?id=${item.storyId}"
                                >${item.storyTitle || `Story ${item.storyId}`}</a
                              >
                            </div>
                            <form method="post" action="/watch/remove">
                              <input type="hidden" name="csrf" value="${options.csrfToken}" />
                              <input type="hidden" name="storyId" value="${item.storyId}" />
                              <input type="hidden" name="kind" value="saved" />
                              <button type="submit" class="text-button">Remove</button>
                            </form>
                          </li>`
                      )}
                    </ul>`
                  : html`<p class="muted">
                      You have no saved stories. Use “Save for later” on a story page.
                    </p>`
              }
            </section>`
        : ""
    }
    ${
      options.securityAlerts && options.securityAlerts.length > 0
        ? html`<section class="settings-section">
            <h2>Security alerts</h2>
            <ul class="security-alerts">
              ${options.securityAlerts.map(
                (alert) =>
                  html`<li>
                    ${
                      alert.kind === "recovery_requested"
                        ? "Verified recovery requested"
                        : "Verified recovery completed"
                    }
                    · ${relativeTime(alert.createdAt)}
                  </li>`
              )}
            </ul>
          </section>`
        : ""
    }
    <section class="settings-section">
      <h2>Devices</h2>
      <p class="muted">
        Push status here is stored on the server for each device. The Push notifications section
        reflects only this browser.
      </p>
      ${
        options.devices.length > 0
          ? html`<ul class="device-list">
              ${raw(devices)}
            </ul>`
          : html`<p class="muted">No devices.</p>`
      }
      <button type="button" id="revoke-all-devices" class="text-button">
        Sign out all devices
      </button>
      <p class="muted">
        Signing out ends sessions on every device but keeps your verified username link and inbox.
        Unverified links with no active device expire after 7 days.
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
          Permanently delete the linked username, devices, inbox, preferences, and notification
          state.
        </p>
        <button type="submit" class="danger-button">Delete my account</button>
      </form>
      <dialog
        id="purge-dialog"
        class="confirm-dialog"
        aria-labelledby="purge-dialog-title"
        aria-describedby="purge-dialog-description"
      >
        <form id="purge-confirm" class="confirm-dialog-content">
          <h2 id="purge-dialog-title">Delete your account?</h2>
          <p id="purge-dialog-description">
            This permanently deletes the linked username, devices, inbox, preferences, and
            notification state. This cannot be undone.
          </p>
          <div class="confirm-dialog-actions">
            <button type="button" class="text-button" data-close-dialog>Cancel</button>
            <button type="submit" class="danger-button">Delete account</button>
          </div>
        </form>
      </dialog>
      <p id="settings-data-status" class="muted" role="status" aria-live="polite"></p>
    </section>`.toString();

  return documentShell({
    title: "Settings | Hack and Chat",
    body,
    currentPath: "/settings",
    noindex: true,
    topicsEnabled: options.topicsEnabled
  });
}
