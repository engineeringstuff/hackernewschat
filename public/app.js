const themeToggle = document.querySelector("#theme-toggle");

const themeColor = document.querySelector("#theme-color");

if (themeToggle) {
  const currentTheme = () =>
    document.documentElement.dataset.theme ||
    (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

  const updateThemeControls = () => {
    const dark = currentTheme() === "dark";
    themeToggle.textContent = dark ? "Light mode" : "Dark mode";
    themeToggle.setAttribute("aria-pressed", String(dark));
    themeToggle.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    if (themeColor) {
      themeColor.setAttribute("content", dark ? "#111111" : "#ff6600");
    }
  };

  updateThemeControls();
  themeToggle.addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    updateThemeControls();
    try {
      localStorage.setItem("theme", next);
    } catch {
      return;
    }
  });
}

if ("serviceWorker" in navigator) {
  let reloadOnControllerChange = false;
  let updatePrompting = false;

  const promptToUpdate = (worker) => {
    if (updatePrompting) {
      return;
    }

    updatePrompting = true;
    if (window.confirm("A new version is available. Reload now?")) {
      reloadOnControllerChange = true;
      worker.postMessage({ type: "SKIP_WAITING" });
    } else {
      updatePrompting = false;
    }
  };

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!reloadOnControllerChange) {
      return;
    }
    window.location.reload();
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { type: "module" })
      .then((registration) => {
        if (registration.waiting && navigator.serviceWorker.controller) {
          promptToUpdate(registration.waiting);
        }

        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          if (!worker) {
            return;
          }

          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              promptToUpdate(worker);
            }
          });
        });
      })
      .catch((error) => {
        console.error("service_worker_registration_failed", error);
      });
  });
}

let deferredPrompt;

const installButton = document.querySelector("#install-app");

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredPrompt = event;
  if (installButton) {
    installButton.hidden = false;
  }
});

installButton?.addEventListener("click", async () => {
  if (!deferredPrompt) {
    installButton.textContent = "Use browser menu";
    window.setTimeout(() => {
      installButton.textContent = "Install app";
    }, 2000);
    return;
  }

  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  installButton.hidden = true;
});

const iosInstall = document.querySelector("#ios-install");
const isIos =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone =
  window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

if (iosInstall && isIos && !standalone) {
  iosInstall.hidden = false;
}

const waitlistForm = document.querySelector("#waitlist-form");
const waitlistStatus = document.querySelector("#waitlist-status");

waitlistForm?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const input = waitlistForm.querySelector("input[type=email]");
  if (!input || !waitlistStatus) {
    return;
  }

  const setStatus = (text, state) => {
    waitlistStatus.textContent = text;
    waitlistStatus.classList.remove("status-success", "status-error");
    if (state) {
      waitlistStatus.classList.add(state);
    }
  };

  setStatus("Saving…");

  try {
    const response = await fetch("/api/waitlist", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({ email: input.value })
    });

    if (!response.ok) {
      throw new Error("waitlist_request_failed");
    }

    setStatus("You're on the list.", "status-success");
    waitlistForm.reset();
  } catch {
    setStatus("Could not save your email. Try again.", "status-error");
  }
});

function announce(message) {
  const live = document.querySelector("#live-region");
  if (live) {
    live.textContent = message;
  }
}

function readCookie(name) {
  const prefix = `${name}=`;
  for (const part of document.cookie.split("; ")) {
    if (part.startsWith(prefix)) {
      return decodeURIComponent(part.slice(prefix.length));
    }
  }
  return "";
}

function csrfToken() {
  return readCookie("csrf") || readCookie("__Host-csrf");
}

function turnstileToken() {
  return document.querySelector("[name=cf-turnstile-response]")?.value || "";
}

async function postJson(url, body) {
  const headers = {
    "content-type": "application/json"
  };
  const token = csrfToken();
  if (token) {
    headers["x-csrf-token"] = token;
  }

  return fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers,
    body: JSON.stringify(body ?? {})
  });
}

async function pollBackfill() {
  const status = document.querySelector("#backfill-status");
  if (!status) {
    return;
  }

  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const response = await fetch("/api/claim/backfill", { credentials: "same-origin" });
      if (response.status === 401) {
        return;
      }
      if (response.ok) {
        const data = await response.json();
        if (data.completed) {
          status.textContent = `History loaded: ${data.comments} comments, ${data.stories} stories.`;
          return;
        }
        status.textContent = `History is loading… ${data.comments} comments, ${data.stories} stories so far.`;
      }
    } catch {
      return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 3000));
  }

  status.textContent = "History is still loading; new replies are already enabled.";
}

pollBackfill();

function showVerification(result, verification) {
  result.replaceChildren();

  const message = document.createElement("p");
  message.textContent = "Signed in. To verify, paste this into your Hacker News profile “about”:";
  const code = document.createElement("code");
  code.textContent = verification.text;
  const button = document.createElement("button");
  button.type = "button";
  button.id = "verify-check";
  button.dataset.token = verification.token;
  button.textContent = "I have added it";

  result.append(message, code, button);
}

const claimForm = document.querySelector("#claim-form");
const claimResult = document.querySelector("#claim-result");

claimForm?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const input = claimForm.querySelector("input[name=username]");
  if (!input || !claimResult) {
    return;
  }

  claimResult.textContent = "Claiming…";

  try {
    const response = await postJson("/api/claim", {
      username: input.value,
      turnstileToken: turnstileToken()
    });
    const data = await response.json().catch(() => ({}));

    if (response.status === 409) {
      claimResult.replaceChildren();
      const message = document.createElement("p");
      message.className = "status-error";
      message.textContent =
        "That username is already claimed. Pair this device from an existing session.";
      const pair = document.createElement("a");
      pair.href = "/pair";
      pair.textContent = "Pair this device";
      const recover = document.createElement("a");
      recover.href = "/recover";
      recover.textContent = "Recover an unverified claim";
      claimResult.append(message, pair, recover);
      return;
    }

    if (!response.ok) {
      claimResult.replaceChildren();
      const message = document.createElement("p");
      message.className = "status-error";
      message.textContent = data.message || "Could not claim that username.";
      claimResult.append(message);
      return;
    }

    if (data.verification) {
      showVerification(claimResult, data.verification);
    } else {
      claimResult.replaceChildren();
      const message = document.createElement("p");
      message.className = "status-success";
      message.textContent = "Signed in.";
      const link = document.createElement("a");
      link.href = "/notifications";
      link.textContent = "Open inbox";
      claimResult.append(message, link);
    }
  } catch {
    claimResult.textContent = "Could not claim that username. Try again.";
  }
});

document.addEventListener("click", async (event) => {
  const target = event.target.closest("#start-verify, #verify-check");
  if (!target || !claimResult) {
    return;
  }

  if (target.id === "start-verify") {
    claimResult.textContent = "Starting verification…";

    try {
      const response = await postJson("/api/verify/start", {});
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.verification) {
        throw new Error("verification_start_failed");
      }
      showVerification(claimResult, data.verification);
    } catch {
      claimResult.textContent = "Could not start verification. Try again.";
    }
    return;
  }

  const token = target.dataset.token;
  if (!token) {
    return;
  }

  target.disabled = true;
  target.textContent = "Checking…";

  try {
    const response = await postJson("/api/verify/check", { token });
    if (!response.ok) {
      throw new Error("verification_failed");
    }

    claimResult.replaceChildren();
    const message = document.createElement("p");
    message.className = "status-success";
    message.textContent = "Verified. Your inbox is ready.";
    const link = document.createElement("a");
    link.href = "/notifications";
    link.textContent = "Open inbox";
    message.tabIndex = -1;
    claimResult.append(message, link);
    message.focus();
  } catch {
    target.disabled = false;
    target.textContent = "I have added it";
    const error = document.createElement("p");
    error.className = "status-error";
    error.textContent = "The verification text was not found in your profile.";
    claimResult.append(error);
    announce("Verification failed.");
  }
});

const pairMint = document.querySelector("#pair-mint");
const pairCode = document.querySelector("#pair-code");
const copyPair = document.querySelector("#copy-pair");

pairMint?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pairCode) {
    return;
  }

  pairCode.textContent = "Creating code…";

  try {
    const response = await postJson("/api/pair", { action: "mint" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error("pair_mint_failed");
    }
    pairCode.textContent = `Code: ${data.code} · Pairing ID: ${data.pairId} (expires in 5 minutes)`;
    if (copyPair) {
      copyPair.hidden = false;
      copyPair.dataset.copy = `Code: ${data.code} Pairing ID: ${data.pairId}`;
    }
    const pairIdInput = pairRedeem?.querySelector("input[name=pair_id]");
    if (pairIdInput) {
      pairIdInput.value = data.pairId;
    }
  } catch {
    pairCode.textContent = "Could not create a pairing code.";
  }
});

copyPair?.addEventListener("click", async () => {
  const value = copyPair.dataset.copy;
  if (!value) {
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    announce("Pairing details copied.");
  } catch {
    announce("Could not copy pairing details.");
  }
});

const pairRedeem = document.querySelector("#pair-redeem");
const pairResult = document.querySelector("#pair-result");

pairRedeem?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pairResult) {
    return;
  }

  const username = pairRedeem.querySelector("input[name=username]");
  const code = pairRedeem.querySelector("input[name=code]");
  const pairId = pairRedeem.querySelector("input[name=pair_id]");
  if (!username || !code || !pairId) {
    return;
  }

  pairResult.textContent = "Pairing…";

  try {
    const response = await postJson("/api/pair", {
      username: username.value,
      code: code.value,
      pairId: pairId.value,
      turnstileToken: turnstileToken()
    });
    if (!response.ok) {
      throw new Error("pair_failed");
    }
    window.location.assign("/notifications");
  } catch {
    pairResult.className = "claim-result status-error";
    pairResult.textContent = "That pairing code is invalid or expired.";
  }
});

const notificationList = document.querySelector(".notification-list");

if (notificationList) {
  const unreadCount = document.querySelector("#unread-count");

  const updateUnread = (delta) => {
    if (!unreadCount) {
      return;
    }
    const current = Number(unreadCount.textContent) || 0;
    unreadCount.textContent = String(Math.max(0, current + delta));
  };

  const markReadLocally = (rows) => {
    const active = document.activeElement;
    const focusWasInRows = active && rows.some((row) => row.contains(active));

    for (const row of rows) {
      row.classList.remove("is-unread");
      row.querySelector("[data-notification-action=read]")?.setAttribute("hidden", "");
      row.querySelector(".unread-dot")?.remove();
    }
    if (rows.length > 0) {
      updateUnread(-rows.length);
    }

    if (focusWasInRows && rows[0]) {
      rows[0].tabIndex = -1;
      rows[0].focus();
    }
  };

  const unreadRows = [...notificationList.querySelectorAll(".notification.is-unread")];
  let readOnScrollArmed = false;
  const armReadOnScroll = () => {
    readOnScrollArmed = true;
  };

  window.addEventListener("scroll", armReadOnScroll, { passive: true, once: true });
  window.addEventListener("pointerdown", armReadOnScroll, { passive: true, once: true });
  window.addEventListener("keydown", armReadOnScroll, { once: true });

  const observer = new IntersectionObserver(
    (entries) => {
      if (!readOnScrollArmed || document.hidden) {
        return;
      }

      const rows = entries.filter((entry) => entry.isIntersecting).map((entry) => entry.target);
      const ids = rows.map((row) => Number(row.dataset.notificationId)).filter(Boolean);

      if (ids.length === 0) {
        return;
      }

      for (const row of rows) {
        observer.unobserve(row);
      }

      postJson("/api/notifications/read", { ids })
        .then((response) => {
          if (!response.ok) {
            return;
          }

          markReadLocally(rows);

          if (new URLSearchParams(window.location.search).get("filter") === "unread") {
            for (const row of rows) {
              row.remove();
            }
          }
        })
        .catch(() => undefined);
    },
    { rootMargin: "100px" }
  );

  for (const row of unreadRows) {
    observer.observe(row);
  }

  let lastDismissedIds = [];
  const bulkUndo = document.querySelector("#bulk-undo");

  document.querySelector("#bulk-dismiss")?.addEventListener("click", async () => {
    const selected = [...notificationList.querySelectorAll(".notification-select:checked")];
    const ids = selected.map((checkbox) => Number(checkbox.dataset.notificationId)).filter(Boolean);

    if (ids.length === 0) {
      announce("Select at least one reply first.");
      return;
    }

    try {
      const response = await postJson("/api/notifications/dismiss", { ids });
      if (!response.ok) {
        throw new Error("bulk_dismiss_failed");
      }

      lastDismissedIds = ids;
      for (const checkbox of selected) {
        checkbox.closest(".notification")?.remove();
      }
      if (bulkUndo) {
        bulkUndo.hidden = false;
      }
      announce(`${ids.length} replies dismissed.`);
    } catch {
      announce("Could not dismiss the selected replies.");
    }
  });

  bulkUndo?.addEventListener("click", async () => {
    if (lastDismissedIds.length === 0) {
      return;
    }

    try {
      const response = await postJson("/api/notifications/restore", {
        ids: lastDismissedIds
      });
      if (!response.ok) {
        throw new Error("bulk_undo_failed");
      }
      window.location.reload();
    } catch {
      announce("Could not restore the dismissed replies.");
    }
  });

  notificationList.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-notification-action]");
    if (!button) {
      return;
    }

    const row = button.closest("[data-notification-id]");
    const id = row ? Number(row.dataset.notificationId) : 0;
    const action = button.dataset.notificationAction;
    if (!id || !action) {
      return;
    }

    button.disabled = true;

    try {
      const response = await postJson(`/api/notifications/${action}`, { ids: [id] });
      if (!response.ok) {
        throw new Error("notification_action_failed");
      }

      if (action === "read") {
        markReadLocally([row]);
      } else {
        sessionStorage.setItem("inbox-focus", "main");
        window.location.reload();
      }
    } catch {
      button.disabled = false;
      announce("Could not update that notification.");
    }
  });
}

const RECOVERY_KEY = "hackernewschat-recovery";
const recoverForm = document.querySelector("#recover-form");
const recoverResult = document.querySelector("#recover-result");

function loadRecovery() {
  try {
    const value = localStorage.getItem(RECOVERY_KEY);
    if (!value) {
      return null;
    }
    const state = JSON.parse(value);
    if (!state || !state.username || !state.token) {
      return null;
    }
    return state;
  } catch {
    return null;
  }
}

function saveRecovery(state) {
  try {
    localStorage.setItem(RECOVERY_KEY, JSON.stringify(state));
  } catch {
    // Storage may be unavailable; the in-page state still works.
  }
}

function clearRecovery() {
  try {
    localStorage.removeItem(RECOVERY_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function recoveryCheckButton(state, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.id = "recover-check";
  button.dataset.token = state.token;
  button.dataset.username = state.username;
  button.textContent = label;
  return button;
}

function renderRecovery(state) {
  if (!recoverResult) {
    return;
  }

  recoverResult.replaceChildren();
  const now = Math.floor(Date.now() / 1000);

  if (state.expiresAt && now >= state.expiresAt) {
    clearRecovery();
    const message = document.createElement("p");
    message.className = "status-error";
    message.textContent = "This recovery proof has expired. Start recovery again.";
    recoverResult.append(message);
    return;
  }

  const message = document.createElement("p");
  if (state.executeAfter) {
    const when = new Date(state.executeAfter * 1000).toLocaleString();
    if (now < state.executeAfter) {
      message.textContent = `Recovery scheduled for ${when}. You can close this page and return after that time.`;
    } else {
      message.textContent = "The cooldown has elapsed. Check recovery now.";
    }
    recoverResult.append(
      message,
      recoveryCheckButton(
        state,
        now < state.executeAfter ? "Check recovery status" : "Complete recovery"
      )
    );
    return;
  }

  message.textContent = "Paste this into your Hacker News profile “about”, then check recovery:";
  const code = document.createElement("code");
  code.textContent = state.text || "";
  recoverResult.append(message, code, recoveryCheckButton(state, "I have added it"));
}

const savedRecovery = loadRecovery();
if (savedRecovery) {
  const input = recoverForm?.querySelector("input[name=username]");
  if (input) {
    input.value = savedRecovery.username;
  }
  renderRecovery(savedRecovery);
}

recoverForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!recoverResult) {
    return;
  }

  const input = recoverForm.querySelector("input[name=username]");
  if (!input) {
    return;
  }

  recoverResult.textContent = "Starting recovery…";

  try {
    const response = await postJson("/api/recover/start", {
      username: input.value,
      turnstileToken: turnstileToken()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.verification) {
      throw new Error("recovery_start_failed");
    }

    const state = {
      username: input.value.trim(),
      token: data.verification.token,
      text: data.verification.text,
      expiresAt: data.verification.expiresAt ?? null,
      executeAfter: null
    };
    saveRecovery(state);
    renderRecovery(state);
  } catch {
    recoverResult.textContent = "Could not start recovery for that username.";
  }
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("#recover-check");
  if (!button) {
    return;
  }

  const token = button.dataset.token;
  const username = button.dataset.username;
  if (!token || !username || !recoverResult) {
    return;
  }

  button.disabled = true;
  button.textContent = "Checking…";

  try {
    const response = await postJson("/api/recover/check", {
      username,
      token,
      turnstileToken: turnstileToken()
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 202) {
      const state = loadRecovery() ?? { username, token, text: "", expiresAt: null };
      state.username = username;
      state.token = token;
      state.executeAfter = data.executeAfter ?? null;
      saveRecovery(state);
      renderRecovery(state);
      return;
    }
    if (!response.ok) {
      clearRecovery();
      throw new Error("recovery_failed");
    }
    clearRecovery();
    window.location.assign("/notifications");
  } catch {
    button.disabled = false;
    button.textContent = "I have added it";
    const error = document.createElement("p");
    error.className = "status-error";
    error.textContent = "Recovery failed or the proof expired. Start recovery again.";
    recoverResult.append(error);
  }
});

if (sessionStorage.getItem("inbox-focus") === "main") {
  sessionStorage.removeItem("inbox-focus");
  document.querySelector("#main")?.focus();
}

const settingsPrefs = document.querySelector("#settings-prefs");
const settingsPrefsStatus = document.querySelector("#settings-prefs-status");

settingsPrefs?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!settingsPrefsStatus) {
    return;
  }

  const replies = settingsPrefs.querySelector("input[name=replies]")?.checked ?? true;
  const storyReplies = settingsPrefs.querySelector("input[name=storyReplies]")?.checked ?? false;
  const pushSnippets = settingsPrefs.querySelector("input[name=pushSnippets]")?.checked ?? false;
  const mutes = (settingsPrefs.querySelector("textarea[name=mutes]")?.value || "")
    .split("\n")
    .map((value) => value.trim())
    .filter(Boolean);

  settingsPrefsStatus.textContent = "Saving…";

  try {
    const response = await postJson("/api/prefs", {
      replies,
      storyReplies,
      pushSnippets,
      mutes
    });
    if (!response.ok) {
      throw new Error("prefs_failed");
    }
    settingsPrefsStatus.textContent = "Preferences saved.";
  } catch {
    settingsPrefsStatus.textContent = "Could not save preferences.";
  }
});

document.addEventListener("click", async (event) => {
  const revoke = event.target.closest("[data-revoke-device]");
  if (revoke) {
    revoke.disabled = true;
    try {
      const response = await postJson("/api/devices/revoke", {
        deviceId: revoke.dataset.revokeDevice
      });
      if (!response.ok) {
        throw new Error("revoke_failed");
      }
      window.location.reload();
    } catch {
      revoke.disabled = false;
      announce("Could not revoke that device.");
    }
    return;
  }

  const revokeAll = event.target.closest("#revoke-all-devices");
  if (revokeAll) {
    revokeAll.disabled = true;
    try {
      const response = await postJson("/api/devices/revoke-all", {});
      if (!response.ok) {
        throw new Error("revoke_all_failed");
      }
      window.location.assign("/");
    } catch {
      revokeAll.disabled = false;
      announce("Could not log out all devices.");
    }
  }
});

const purgeForm = document.querySelector("#purge-account");
const settingsDataStatus = document.querySelector("#settings-data-status");

purgeForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!settingsDataStatus) {
    return;
  }

  if (!window.confirm("Delete the account and all inbox data permanently?")) {
    return;
  }

  settingsDataStatus.textContent = "Deleting…";

  try {
    const response = await postJson("/api/account/purge", {});
    if (!response.ok) {
      throw new Error("purge_failed");
    }
    window.location.assign("/");
  } catch {
    settingsDataStatus.textContent = "Could not delete the account.";
  }
});

async function refreshUnreadBadge() {
  const badge = document.querySelector("#unread-badge");
  if (!badge) {
    return;
  }

  try {
    const response = await fetch("/api/unread", { credentials: "same-origin" });
    if (!response.ok) {
      badge.hidden = true;
      return;
    }
    const data = await response.json();
    const unread = Number(data.unread) || 0;
    badge.textContent = unread > 99 ? "99+" : String(unread);
    badge.hidden = unread === 0;
  } catch {
    badge.hidden = true;
  }
}

refreshUnreadBadge();
