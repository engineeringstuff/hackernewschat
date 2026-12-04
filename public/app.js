const pushLanding = new URL(window.location.href);
if (pushLanding.searchParams.get("ref") === "push") {
  for (const key of ["ref", "sub", "sig", "exp", "comment"]) {
    pushLanding.searchParams.delete(key);
  }
  history.replaceState(null, "", pushLanding);
}

const themeToggle = document.querySelector("#theme-toggle");

const themeColor = document.querySelector("#theme-color");

if (themeToggle) {
  const currentTheme = () =>
    document.documentElement.dataset.theme ||
    (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

  const updateThemeControls = () => {
    const dark = currentTheme() === "dark";
    themeToggle.textContent = dark ? "Light mode" : "Dark mode";
    themeToggle.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    if (themeColor) {
      themeColor.setAttribute("content", dark ? "#0b1211" : "#2dd4bf");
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

const readingToggle = document.querySelector("#reading-toggle");

if (readingToggle) {
  const isReading = () => document.documentElement.dataset.reading === "on";

  const setReading = (on) => {
    if (on) {
      document.documentElement.dataset.reading = "on";
    } else {
      delete document.documentElement.dataset.reading;
    }
    readingToggle.textContent = on ? "Exit reading mode" : "Reading mode";
    readingToggle.setAttribute("aria-pressed", String(on));
    try {
      localStorage.setItem("readingMode", on ? "on" : "off");
    } catch {
      // Ignore storage failures.
    }
  };

  setReading(isReading());
  readingToggle.addEventListener("click", () => setReading(!isReading()));

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const editing =
      target instanceof HTMLElement &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

    if (event.key === "Escape" && isReading()) {
      setReading(false);
      readingToggle.focus();
      return;
    }

    if (
      (event.key === "r" || event.key === "R") &&
      !event.repeat &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !editing
    ) {
      setReading(!isReading());
    }
  });
}

const SITE_NOTICE_KEY = "hackandchat:site-notice-dismissed";
const siteNoticeDismiss = document.querySelector("[data-dismiss-site-notice]");

if (siteNoticeDismiss) {
  siteNoticeDismiss.addEventListener("click", () => {
    document.documentElement.dataset.siteNotice = "dismissed";
    try {
      localStorage.setItem(SITE_NOTICE_KEY, "1");
    } catch {
      // Dismissal remains session-only.
    }
    document.querySelector("#main")?.focus({ preventScroll: true });
  });
}

const HOME_INTRO_KEY = "hackandchat:home-intro-dismissed";
const homeIntroDismiss = document.querySelector("[data-dismiss-home-intro]");

if (homeIntroDismiss) {
  homeIntroDismiss.addEventListener("click", () => {
    document.documentElement.dataset.homeIntro = "dismissed";
    try {
      localStorage.setItem(HOME_INTRO_KEY, "1");
    } catch {
      // Dismissal remains session-only.
    }
    document.querySelector("#main")?.focus({ preventScroll: true });
  });
}

const COMMENT_STATE_KEY = "hackandchat:comment-state";
const COMMENT_STATE_LIMIT = 1_000;

function readCommentState() {
  try {
    const raw = JSON.parse(localStorage.getItem(COMMENT_STATE_KEY) ?? "{}");
    return {
      comments: new Set(
        Array.isArray(raw?.comments) ? raw.comments.filter((id) => typeof id === "string") : []
      ),
      replies: new Set(
        Array.isArray(raw?.replies) ? raw.replies.filter((id) => typeof id === "string") : []
      )
    };
  } catch {
    return { comments: new Set(), replies: new Set() };
  }
}

function trimCommentState(set) {
  while (set.size > COMMENT_STATE_LIMIT) {
    const oldest = set.values().next().value;
    if (oldest === undefined) {
      break;
    }
    set.delete(oldest);
  }
}

function saveCommentState(state) {
  trimCommentState(state.comments);
  trimCommentState(state.replies);
  try {
    localStorage.setItem(
      COMMENT_STATE_KEY,
      JSON.stringify({
        comments: [...state.comments],
        replies: [...state.replies]
      })
    );
  } catch {
    // Collapse state remains session-only when storage is unavailable.
  }
}

function rememberCommentState(set, id, remembered) {
  set.delete(id);
  if (remembered) {
    set.add(id);
  }
}

const commentState = readCommentState();
const commentToggles = document.querySelectorAll(".comment-toggle");
const replyDetails = document.querySelectorAll(".comment-replies");

function applyCommentCollapse(toggle) {
  const id = toggle.dataset.commentId;
  const body = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
  if (!id || !body) {
    return;
  }
  const collapsed = commentState.comments.has(id);
  body.hidden = collapsed;
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.textContent = collapsed ? "[+]" : "[−]";
  const author = toggle.dataset.author || "unknown";
  toggle.setAttribute("aria-label", `${collapsed ? "Expand" : "Collapse"} comment by ${author}`);
  toggle.title = collapsed ? "Expand comment" : "Collapse comment";
}

function applyReplyCollapse(details) {
  const id = details.dataset.commentId;
  details.open = !(id && commentState.replies.has(id));
}

if (commentToggles.length > 0) {
  commentToggles.forEach((toggle) => {
    toggle.removeAttribute("data-collapse-pending");
    applyCommentCollapse(toggle);
  });

  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) {
      return;
    }
    const toggle = event.target.closest(".comment-toggle");
    if (!toggle) {
      return;
    }

    const body = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    if (!body) {
      return;
    }

    const expanding = body.hidden;
    body.hidden = !expanding;
    toggle.setAttribute("aria-expanded", String(expanding));
    toggle.textContent = expanding ? "[−]" : "[+]";
    const author = toggle.dataset.author || "unknown";
    toggle.setAttribute("aria-label", `${expanding ? "Collapse" : "Expand"} comment by ${author}`);
    toggle.title = expanding ? "Collapse comment" : "Expand comment";
    const id = toggle.dataset.commentId;
    if (id) {
      rememberCommentState(commentState.comments, id, !expanding);
      saveCommentState(commentState);
    }
  });
}

if (replyDetails.length > 0) {
  replyDetails.forEach(applyReplyCollapse);

  replyDetails.forEach((details) => {
    const summary = details.querySelector("summary");
    const id = details.dataset.commentId;
    if (!summary || !id) {
      return;
    }
    summary.addEventListener("click", () => {
      const nextOpen = !details.open;
      rememberCommentState(commentState.replies, id, !nextOpen);
      saveCommentState(commentState);
    });
  });
}

if (commentToggles.length > 0 || replyDetails.length > 0) {
  window.addEventListener("storage", (event) => {
    if (event.key !== COMMENT_STATE_KEY) {
      return;
    }
    const next = readCommentState();
    commentState.comments.clear();
    next.comments.forEach((id) => commentState.comments.add(id));
    commentState.replies.clear();
    next.replies.forEach((id) => commentState.replies.add(id));
    commentToggles.forEach((toggle) => applyCommentCollapse(toggle));
    replyDetails.forEach((details) => applyReplyCollapse(details));
  });
}

document.querySelectorAll("[data-share-path]").forEach((button) => {
  button.hidden = false;
});

function addNewCommentLabel(comment) {
  const meta = comment.querySelector(".comment-meta");
  if (!meta || meta.querySelector(".new-comment-label")) {
    return;
  }
  const label = document.createElement("span");
  label.className = "sr-only new-comment-label";
  label.textContent = "New comment. ";
  meta.prepend(label);
}

function clearNewComment(comment) {
  comment.classList.remove("comment-new");
  delete comment.dataset.highlightViewed;
  comment.querySelector(".new-comment-label")?.remove();
}

function markNewComments() {
  const section = document.querySelector("#comments[data-story-id]");
  const storyId = section?.dataset.storyId;
  if (!storyId) {
    return;
  }

  const key = `comments-new-after:${storyId}`;
  let since = 0;
  try {
    since = Number(sessionStorage.getItem(key) ?? "0");
    sessionStorage.removeItem(key);
  } catch {
    return;
  }

  if (!Number.isSafeInteger(since) || since <= 0) {
    return;
  }

  const comments = Array.from(document.querySelectorAll(".comment")).filter((comment) => {
    const id = Number(comment.id.replace(/^comment-/, ""));
    return Number.isSafeInteger(id) && id > since;
  });
  if (comments.length === 0) {
    return;
  }

  comments.forEach((comment) => {
    comment.classList.add("comment-new");
    addNewCommentLabel(comment);
  });

  if (!("IntersectionObserver" in window)) {
    window.setTimeout(() => comments.forEach((comment) => clearNewComment(comment)), 10_000);
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) {
          return;
        }
        const comment = entry.target;
        observer.unobserve(comment);
        comment.dataset.highlightViewed = "true";
        window.setTimeout(() => clearNewComment(comment), 10_000);
      });
    },
    { threshold: 0 }
  );

  comments.forEach((comment) => observer.observe(comment));
}

markNewComments();

let sessionProbePromise = null;

async function getSessionProbe() {
  if (!sessionProbePromise) {
    sessionProbePromise = fetch("/api/session", { credentials: "same-origin" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => data ?? { user: null, unread: 0 })
      .catch(() => ({ user: null, unread: 0 }));
  }
  return sessionProbePromise;
}

async function getSessionUser() {
  const data = await getSessionProbe();
  return data.user ?? null;
}

function invalidateSessionUser() {
  sessionProbePromise = null;
}

const watchToggle = document.querySelector("#watch-toggle");
const saveToggle = document.querySelector("#save-toggle");

if (watchToggle || saveToggle) {
  const storyId = Number((watchToggle ?? saveToggle).dataset.storyId);
  const watchStatus = document.querySelector("#watch-status");
  const threadAuthDialog = document.querySelector("#thread-auth-dialog");
  const threadToggles = [watchToggle, saveToggle].filter(Boolean);
  let signedIn = false;
  let verified = false;

  const setToggleState = (toggle, active, activeLabel, idleLabel) => {
    if (!toggle) {
      return;
    }
    toggle.textContent = active ? activeLabel : idleLabel;
    toggle.setAttribute("aria-pressed", String(active));
  };
  const setWatchState = (watching) =>
    setToggleState(watchToggle, watching, "Watching thread", "Watch thread");
  const setSavedState = (saved) => setToggleState(saveToggle, saved, "Saved", "Save for later");
  const setWatchStatus = (text) => {
    if (watchStatus) {
      watchStatus.textContent = text;
    }
  };
  const setTogglesHidden = (hidden) => {
    for (const toggle of threadToggles) {
      toggle.hidden = hidden;
    }
  };

  const openThreadAuthDialog = () => {
    if (threadAuthDialog && typeof threadAuthDialog.showModal === "function") {
      threadAuthDialog.showModal();
      return;
    }
    window.location.assign("/claim");
  };

  if (threadAuthDialog) {
    threadAuthDialog
      .querySelector("[data-close-dialog]")
      ?.addEventListener("click", () => threadAuthDialog.close());
    threadAuthDialog.addEventListener("click", (event) => {
      if (event.target !== threadAuthDialog) {
        return;
      }
      const bounds = threadAuthDialog.getBoundingClientRect();
      const outside =
        event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom;
      if (outside) {
        threadAuthDialog.close();
      }
    });
  }

  const loadWatchState = async () => {
    const user = await getSessionUser();
    signedIn = Boolean(user);
    verified = Boolean(user?.verified);
    setTogglesHidden(false);

    if (!signedIn || !verified) {
      setWatchState(false);
      setSavedState(false);
      return;
    }

    try {
      const response = await fetch(`/api/watch/status?storyId=${storyId}`, {
        credentials: "same-origin"
      });
      if (!response.ok) {
        return;
      }
      const data = await response.json();
      if (!data.verified) {
        setWatchState(false);
        setSavedState(false);
        return;
      }
      setWatchState(Boolean(data.watching));
      setSavedState(Boolean(data.saved));
    } catch {
      // Keep the default state when the status probe fails.
    }
  };

  const updateThread = async (kind) => {
    const toggle = kind === "saved" ? saveToggle : watchToggle;
    if (!toggle) {
      return;
    }
    if (!signedIn) {
      openThreadAuthDialog();
      return;
    }
    if (!verified) {
      window.location.assign("/claim");
      return;
    }
    const active = toggle.getAttribute("aria-pressed") === "true";
    for (const item of threadToggles) {
      item.disabled = true;
    }
    setWatchStatus("");
    try {
      const response = await postJson(
        active ? "/api/watch/remove" : "/api/watch",
        active ? { storyId } : { storyId, mode: kind }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401) {
          signedIn = false;
          setWatchState(false);
          setSavedState(false);
          openThreadAuthDialog();
          return;
        }
        if (data.error === "verification_required") {
          window.location.assign("/claim");
          return;
        }
        let message = "Could not update this thread.";
        if (data.error === "watch_limit") {
          message = "You are watching the maximum number of threads.";
        } else if (data.error === "saved_limit") {
          message = "You have saved the maximum number of stories.";
        }
        setWatchStatus(message);
        return;
      }

      if (active) {
        setWatchState(false);
        setSavedState(false);
        setWatchStatus(
          kind === "saved" ? "Removed from saved stories." : "Stopped watching this thread."
        );
      } else if (kind === "saved") {
        setWatchState(false);
        setSavedState(true);
        setWatchStatus("Saved for later.");
      } else {
        setSavedState(false);
        setWatchState(true);
        setWatchStatus("Watching this thread.");
      }
    } catch {
      setWatchStatus("Could not update this thread.");
    } finally {
      for (const item of threadToggles) {
        item.disabled = false;
      }
    }
  };

  loadWatchState();
  if (watchToggle) {
    watchToggle.addEventListener("click", () => updateThread("watch"));
  }
  if (saveToggle) {
    saveToggle.addEventListener("click", () => updateThread("saved"));
  }
}

const topicFollow = document.querySelector("#topic-follow");

if (topicFollow) {
  const topicId = topicFollow.dataset.topicId ?? "";
  const topicLabel = topicFollow.dataset.topicLabel ?? "this topic";
  const topicFollowStatus = document.querySelector("#topic-follow-status");
  const topicFollowDialog = document.querySelector("#topic-follow-dialog");
  let signedIn = false;
  let verified = false;
  let following = false;
  let topicFollowStatusTimer = 0;

  const setTopicFollowStatus = (text, clearAfter = 0) => {
    window.clearTimeout(topicFollowStatusTimer);
    if (topicFollowStatus) {
      topicFollowStatus.textContent = text;
    }
    if (clearAfter > 0) {
      topicFollowStatusTimer = window.setTimeout(() => {
        if (topicFollowStatus) {
          topicFollowStatus.textContent = "";
        }
      }, clearAfter);
    }
  };

  const setTopicFollowState = (next) => {
    following = next;
    topicFollow.textContent = next ? "Following" : "Follow";
    topicFollow.setAttribute(
      "aria-label",
      next ? `Following ${topicLabel} topic` : `Follow ${topicLabel} topic`
    );
    topicFollow.setAttribute("aria-pressed", String(next));
    topicFollow.classList.toggle("is-following", next);
  };

  const openTopicFollowDialog = () => {
    if (topicFollowDialog && typeof topicFollowDialog.showModal === "function") {
      topicFollowDialog.showModal();
      return;
    }
    window.location.assign("/claim");
  };

  if (topicFollowDialog) {
    topicFollowDialog
      .querySelector("[data-close-dialog]")
      ?.addEventListener("click", () => topicFollowDialog.close());
    topicFollowDialog.addEventListener("click", (event) => {
      if (event.target !== topicFollowDialog) {
        return;
      }
      const bounds = topicFollowDialog.getBoundingClientRect();
      const outside =
        event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom;
      if (outside) {
        topicFollowDialog.close();
      }
    });
  }

  const loadTopicFollowState = async () => {
    try {
      const response = await fetch(`/api/topics/follow?topic=${encodeURIComponent(topicId)}`, {
        credentials: "same-origin"
      });
      if (!response.ok) {
        return;
      }
      const data = await response.json();
      if (!data.enabled) {
        topicFollow.hidden = true;
        return;
      }
      signedIn = Boolean(data.signedIn);
      verified = Boolean(data.verified);
      setTopicFollowState(Boolean(data.following));
      topicFollow.hidden = false;
    } catch {
      // Leave the follow control hidden when the status probe fails.
    }
  };

  loadTopicFollowState();
  topicFollow.addEventListener("click", async () => {
    if (!signedIn) {
      openTopicFollowDialog();
      return;
    }
    if (!verified) {
      window.location.assign("/claim");
      return;
    }

    topicFollow.disabled = true;
    setTopicFollowStatus("");
    try {
      const response = await postJson("/api/topics/follow", {
        topic: topicId,
        follow: !following
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (data.error === "verification_required") {
          window.location.assign("/claim");
          return;
        }
        if (response.status === 401) {
          signedIn = false;
          openTopicFollowDialog();
          return;
        }
        setTopicFollowStatus(
          data.error === "subscription_limit"
            ? "You are following the maximum number of topics."
            : "Could not update this topic."
        );
        return;
      }
      setTopicFollowState(Boolean(data.following));
      setTopicFollowStatus(
        data.following ? `Following ${topicLabel}.` : `Unfollowed ${topicLabel}.`,
        4000
      );
    } catch {
      setTopicFollowStatus("Could not update this topic.");
    } finally {
      topicFollow.disabled = false;
    }
  });
}

if ("serviceWorker" in navigator) {
  let reloadOnControllerChange = false;
  let pendingUpdateWorker = null;

  const activateUpdate = () => {
    if (!pendingUpdateWorker) {
      return;
    }

    const worker = pendingUpdateWorker;
    pendingUpdateWorker = null;
    reloadOnControllerChange = true;
    worker.postMessage({ type: "SKIP_WAITING" });
  };

  const showUpdateBanner = () => {
    if (document.querySelector("#update-banner")) {
      return;
    }

    const banner = document.createElement("div");
    banner.id = "update-banner";
    banner.className = "update-banner";
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "App update");

    const message = document.createElement("span");
    message.textContent = "A new version is available.";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "update-banner-action";
    button.textContent = "Refresh";
    button.addEventListener("click", activateUpdate);

    banner.append(message, button);
    document.body.append(banner);
    announce("A new version is available. Refresh to update.");
  };

  const handleUpdate = (worker) => {
    if (pendingUpdateWorker || reloadOnControllerChange) {
      return;
    }

    pendingUpdateWorker = worker;
    if (document.visibilityState === "hidden") {
      activateUpdate();
      return;
    }

    showUpdateBanner();
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      activateUpdate();
    }
  });

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!reloadOnControllerChange) {
      return;
    }
    window.location.reload();
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { type: "module", updateViaCache: "none" })
      .then((registration) => {
        if (registration.waiting && navigator.serviceWorker.controller) {
          handleUpdate(registration.waiting);
        }

        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          if (!worker) {
            return;
          }

          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              handleUpdate(worker);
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

const IOS_INSTALL_KEY = "hackandchat:ios-install-dismissed";
const iosInstall = document.querySelector("#ios-install");
const isIos =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone =
  window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

let iosInstallDismissed = false;
try {
  iosInstallDismissed = localStorage.getItem(IOS_INSTALL_KEY) === "1";
} catch {
  // Show the hint when storage is unavailable.
}

if (iosInstall && isIos && !standalone && !iosInstallDismissed) {
  iosInstall.hidden = false;
}

const iosInstallDismiss = document.querySelector("[data-dismiss-ios-install]");
if (iosInstallDismiss) {
  iosInstallDismiss.addEventListener("click", () => {
    if (iosInstall) {
      iosInstall.hidden = true;
    }
    try {
      localStorage.setItem(IOS_INSTALL_KEY, "1");
    } catch {
      // Dismissal remains session-only.
    }
    document.querySelector("#main")?.focus({ preventScroll: true });
  });
}

const desktopInstall = document.querySelector("#desktop-install");
const userAgent = navigator.userAgent;
const isMobile = /Android|iPad|iPhone|iPod|Mobile/i.test(userAgent);
const isFirefox = /Firefox\//i.test(userAgent);
const isSafariDesktop =
  !isIos &&
  !isMobile &&
  /Safari\//i.test(userAgent) &&
  !/Chrome\/|Chromium\/|Edg\/|OPR\/|CriOS\//i.test(userAgent);

if (desktopInstall && !standalone && !isIos && !isMobile) {
  if (isFirefox) {
    desktopInstall.textContent =
      "Firefox does not support installing web apps. Open Hack and Chat in Chrome or Edge to install it.";
    desktopInstall.hidden = false;
  } else if (isSafariDesktop) {
    desktopInstall.textContent = "In Safari, use File → Add to Dock to install Hack and Chat.";
    desktopInstall.hidden = false;
  }
}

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

function setClaimHeading(eyebrow, title, description) {
  const eyebrowElement = document.querySelector("#claim-eyebrow");
  const titleElement = document.querySelector("#claim-title");
  const descriptionElement = document.querySelector("#claim-lede");
  if (eyebrowElement) {
    eyebrowElement.textContent = eyebrow;
  }
  if (titleElement) {
    titleElement.textContent = title;
  }
  if (descriptionElement) {
    descriptionElement.textContent = description;
  }
}

function claimErrorTitle(error) {
  switch (error) {
    case "turnstile_failed":
      return "Complete the human check";
    case "unknown_username":
      return "Username not found";
    case "invalid_username":
      return "Invalid username";
    case "rate_limited":
      return "Too many attempts";
    default:
      return "Could not link username";
  }
}

function claimErrorMessage(error) {
  switch (error) {
    case "turnstile_failed":
      return "The human check did not complete. Tick the box above, then try again.";
    case "unknown_username":
      return "We could not find that Hacker News username. Check the spelling and capitalization.";
    case "invalid_username":
      return "Use letters, numbers, underscores, or hyphens (up to 32 characters).";
    case "rate_limited":
      return "Too many attempts. Wait a minute, then try again.";
    default:
      return "Something went wrong. Try again.";
  }
}

function claimCard(heading, message, tone) {
  const card = document.createElement("section");
  card.className = "claim-card";
  const title = document.createElement("h2");
  title.textContent = heading;
  const body = document.createElement("p");
  if (tone) {
    body.className = tone;
  }
  body.textContent = message;
  card.append(title, body);
  return card;
}

function showVerification(result, verification) {
  setClaimHeading(
    "One more step",
    "Verify your profile",
    "Add the code below to your Hacker News profile to finish setup."
  );

  const card = createVerificationCard();
  const code = document.createElement("code");
  code.textContent = verification.text;

  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "text-button";
  copy.dataset.copy = verification.text;
  copy.textContent = "Copy code";

  const codeRow = document.createElement("div");
  codeRow.className = "verify-code";
  codeRow.append(code, copy);

  const button = document.createElement("button");
  button.type = "button";
  button.id = "verify-check";
  button.className = "button-link";
  button.dataset.token = verification.token;
  button.textContent = "I have added it";

  card.append(codeRow, button);
  result.replaceChildren(card);
  const heading = card.querySelector("h2");
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
}

function createVerificationCard() {
  const card = document.createElement("section");
  card.className = "claim-card claim-verify";

  const title = document.createElement("h2");
  title.textContent = "Your verification code";

  const message = document.createElement("p");
  message.className = "muted";
  message.textContent =
    "Paste this code into the “about” field of your Hacker News profile, save it, then confirm.";

  card.append(title, message);
  return card;
}

const claimForm = document.querySelector("#claim-form");
const claimResult = document.querySelector("#claim-result");
const claimEntry = document.querySelector("#claim-entry");

claimForm?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const input = claimForm.querySelector("input[name=username]");
  const submitButton = claimForm.querySelector("button[type=submit]");
  if (!input || !claimResult) {
    return;
  }

  const resetSubmit = () => {
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = "Claim username";
    }
  };

  if (claimForm.querySelector(".cf-turnstile") && !turnstileToken()) {
    claimResult.replaceChildren(
      claimCard(
        "Complete the human check",
        "Tick the box above, then claim your username.",
        "status-error"
      )
    );
    return;
  }

  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = "Claiming…";
  }
  claimResult.textContent = "Linking…";

  try {
    const response = await postJson("/api/claim", {
      username: input.value,
      turnstileToken: turnstileToken()
    });
    const data = await response.json().catch(() => ({}));

    if (response.status === 409) {
      const card = claimCard(
        "Username already linked",
        "That username is already linked. Add this device from an existing session.",
        "status-error"
      );
      const pair = document.createElement("a");
      pair.href = "/pair";
      pair.textContent = "Add this device";
      const recover = document.createElement("a");
      recover.href = "/recover";
      recover.textContent = "Recover access";
      card.append(pair, recover);
      claimResult.replaceChildren(card);
      window.turnstile?.reset?.();
      resetSubmit();
      return;
    }

    if (!response.ok) {
      const error = typeof data.error === "string" ? data.error : "";
      claimResult.replaceChildren(
        claimCard(claimErrorTitle(error), data.message || claimErrorMessage(error), "status-error")
      );
      window.turnstile?.reset?.();
      resetSubmit();
      return;
    }

    if (claimEntry) {
      claimEntry.hidden = true;
    }

    if (data.verification) {
      showVerification(claimResult, data.verification);
    } else if (data.verified) {
      setClaimHeading(
        "Account",
        "You're signed in",
        data.username ? `Signed in as ${data.username}.` : "Signed in."
      );
      const card = claimCard("Your inbox is ready", "Open it to see replies to your comments.");
      const link = document.createElement("a");
      link.className = "button-link";
      link.href = "/notifications";
      link.textContent = "Open inbox";
      card.append(link);
      claimResult.replaceChildren(card);
      link.focus();
    } else {
      setClaimHeading(
        "Almost there",
        "Verify your profile",
        "Verification is required to enable push notifications."
      );
      const card = claimCard("Profile linked", "Verify your profile to enable push notifications.");
      const link = document.createElement("a");
      link.className = "button-link";
      link.href = "/claim";
      link.textContent = "Verify profile";
      card.append(link);
      claimResult.replaceChildren(card);
      link.focus();
    }
    invalidateSessionUser();
    refreshAuthAction();
  } catch {
    claimResult.replaceChildren(
      claimCard("Could not link username", "Something went wrong. Try again.", "status-error")
    );
    resetSubmit();
  }
});

document.addEventListener("click", async (event) => {
  const target = event.target.closest("#start-verify, #verify-check");
  if (!target || !claimResult) {
    return;
  }

  if (target.id === "start-verify") {
    target.disabled = true;
    target.textContent = "Starting…";

    try {
      const response = await postJson("/api/verify/start", {});
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.verification) {
        throw new Error("verification_start_failed");
      }
      showVerification(claimResult, data.verification);
    } catch {
      target.disabled = false;
      target.textContent = "Verify profile";
      const card = target.closest(".claim-card") ?? claimResult;
      card.querySelector(".verify-error")?.remove();
      const error = document.createElement("p");
      error.className = "status-error verify-error";
      error.textContent = "Could not start verification. Try again.";
      card.append(error);
      announce("Could not start verification. Try again.");
    }
    return;
  }

  const token = target.dataset.token;
  if (!token) {
    return;
  }

  target.disabled = true;
  target.textContent = "Checking…";

  const container = target.closest(".claim-card") ?? claimResult;
  const clearError = () => container.querySelector(".verify-error")?.remove();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const attempts = 6;
  let pending = false;

  const fail = (message) => {
    target.disabled = false;
    target.textContent = "I have added it";
    clearError();
    const error = document.createElement("p");
    error.className = "status-error verify-error";
    error.textContent = message;
    container.append(error);
    announce(message);
  };

  try {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const response = await postJson("/api/verify/check", { token });
      const data = await response.json().catch(() => ({}));

      if (response.ok) {
        if (claimEntry) {
          claimEntry.hidden = true;
        }
        setClaimHeading("You're all set", "Profile verified", "Verification is complete.");

        const card = claimCard(
          "Profile verified",
          "Your inbox is ready and push notifications are available."
        );
        const link = document.createElement("a");
        link.className = "button-link";
        link.href = "/notifications";
        link.textContent = "Open inbox";
        card.append(link);
        claimResult.replaceChildren(card);
        link.focus();
        invalidateSessionUser();
        refreshAuthAction();
        return;
      }

      if (data.error === "verification_pending" && attempt < attempts - 1) {
        if (!pending) {
          pending = true;
          announce("Hacker News can take up to a minute to publish your profile change.");
        }
        clearError();
        const note = document.createElement("p");
        note.className = "muted verify-error";
        note.textContent =
          "Hacker News can take up to a minute to publish your profile change. Checking again…";
        container.append(note);
        target.textContent = "Waiting for Hacker News…";
        await wait(15_000);
        if (!container.isConnected) {
          return;
        }
        target.textContent = "Checking…";
        continue;
      }

      if (data.error === "rate_limited") {
        fail("Too many attempts. Wait a minute, then try again.");
        return;
      }

      break;
    }

    fail(
      pending
        ? "Hacker News has not published the code yet. Wait a minute, then try again."
        : "The verification text was not found in your profile."
    );
  } catch {
    fail("Could not check verification. Try again.");
  }
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("#claim-result [data-copy]");
  if (!button) {
    return;
  }

  const value = button.dataset.copy;
  if (!value) {
    return;
  }

  try {
    await navigator.clipboard.writeText(value);
    announce("Verification code copied.");
  } catch {
    announce("Could not copy the verification code.");
  }
});

const shareResetTimers = new WeakMap();

document.addEventListener("click", async (event) => {
  if (!(event.target instanceof Element)) {
    return;
  }
  const button = event.target.closest("[data-share-path]");
  if (!button) {
    return;
  }

  const path = button.dataset.sharePath;
  if (!path) {
    return;
  }
  const url = new URL(path, window.location.origin).toString();

  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: document.title, url });
      return;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        return;
      }
    }
  }

  const label = button.getAttribute("aria-label") || "Share";
  try {
    await navigator.clipboard.writeText(url);
    const previous = shareResetTimers.get(button);
    if (previous) {
      window.clearTimeout(previous);
    }
    button.textContent = "Copied";
    button.setAttribute("aria-label", "Link copied.");
    announce("Link copied.");
    shareResetTimers.set(
      button,
      window.setTimeout(() => {
        button.textContent = "Share";
        button.setAttribute("aria-label", label);
        shareResetTimers.delete(button);
      }, 2_000)
    );
  } catch {
    announce("Could not copy the link.");
  }
});

document.addEventListener("click", async (event) => {
  if (!(event.target instanceof Element)) {
    return;
  }
  const button = event.target.closest("[data-mute-author]");
  if (!button) {
    return;
  }

  const author = button.dataset.muteAuthor;
  if (!author) {
    return;
  }

  if (button.getAttribute("aria-disabled") === "true") {
    return;
  }

  const label = button.getAttribute("aria-label") || "Mute author";
  button.setAttribute("aria-disabled", "true");
  button.setAttribute("aria-busy", "true");
  button.textContent = "Muting…";
  try {
    const response = await postJson("/api/mute", { author, muted: true });
    if (!response.ok) {
      throw new Error("mute_failed");
    }
    button.textContent = "Author muted";
    button.setAttribute("aria-label", `Author muted: ${author}`);
    button.removeAttribute("aria-busy");
    announce(`Muted ${author}.`);
  } catch {
    button.removeAttribute("aria-busy");
    button.removeAttribute("aria-disabled");
    button.textContent = "Mute author";
    button.setAttribute("aria-label", label);
    announce("Could not mute author.");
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
    pairCode.textContent = `Code: ${data.code} · Device ID: ${data.pairId} (expires in 5 minutes)`;
    if (copyPair) {
      copyPair.hidden = false;
      copyPair.dataset.copy = `Code: ${data.code} Device ID: ${data.pairId}`;
    }
    const pairQr = document.querySelector("#pair-qr");
    if (pairQr) {
      try {
        const qrResponse = await fetch("/api/pair/qr", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            ...(csrfToken() ? { "x-csrf-token": csrfToken() } : {})
          },
          body: JSON.stringify({
            data: `${window.location.origin}/pair#code=${encodeURIComponent(data.code)}&pairId=${encodeURIComponent(data.pairId)}`
          })
        });
        if (qrResponse.ok) {
          const image = document.createElement("img");
          image.src = `data:image/svg+xml;base64,${btoa(await qrResponse.text())}`;
          image.alt = "Device sign-in QR code";
          image.width = 180;
          image.height = 180;
          pairQr.replaceChildren(image);
          pairQr.hidden = false;
        }
      } catch {
        // The copyable code remains available if QR rendering fails.
      }
    }
    const pairIdInput = pairRedeem?.querySelector("input[name=pair_id]");
    if (pairIdInput) {
      pairIdInput.value = data.pairId;
    }
  } catch {
    pairCode.textContent = "Could not create a device code.";
  }
});

copyPair?.addEventListener("click", async () => {
  const value = copyPair.dataset.copy;
  if (!value) {
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    announce("Device details copied.");
  } catch {
    announce("Could not copy device details.");
  }
});

const pairRedeem = document.querySelector("#pair-redeem");
const pairResult = document.querySelector("#pair-result");
if (pairRedeem && window.location.hash.length > 1) {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const codeInput = pairRedeem.querySelector("input[name=code]");
  const pairIdInput = pairRedeem.querySelector("input[name=pair_id]");
  if (codeInput && fragment.get("code")) {
    codeInput.value = fragment.get("code") || "";
  }
  if (pairIdInput && fragment.get("pairId")) {
    pairIdInput.value = fragment.get("pairId") || "";
  }
}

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

  pairResult.textContent = "Adding…";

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
    pairResult.textContent =
      "That code is invalid or expired. Create a new code on your existing device.";
  }
});

const notificationList = document.querySelector(".notification-list");

if (notificationList) {
  const unreadCount = document.querySelector("#unread-count");

  const updateUnread = (delta) => {
    const badge = document.querySelector("#unread-badge");
    const current = Number(unreadCount?.textContent ?? badge?.textContent ?? 0) || 0;
    const next = Math.max(0, current + delta);
    if (unreadCount) {
      unreadCount.textContent = String(next);
    }
    if (badge) {
      badge.textContent = next > 99 ? "99+" : String(next);
      badge.hidden = next === 0;
    }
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
      const unreadDismissed = selected.filter((checkbox) =>
        checkbox.closest(".notification")?.classList.contains("is-unread")
      ).length;
      for (const checkbox of selected) {
        checkbox.closest(".notification")?.remove();
      }
      updateUnread(-unreadDismissed);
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

const RECOVERY_KEY = "hackandchat-recovery";
const recoverForm = document.querySelector("#recover-form");
const recoverResult = document.querySelector("#recover-result");

function loadRecovery() {
  try {
    const value = localStorage.getItem(RECOVERY_KEY);
    if (!value) {
      return null;
    }
    const state = JSON.parse(value);
    if (
      !state ||
      !state.username ||
      !state.token ||
      !state.secret ||
      (state.expiresAt && state.expiresAt <= Math.floor(Date.now() / 1000))
    ) {
      clearRecovery();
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
  button.dataset.secret = state.secret || "";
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
  const savedCode = document.createElement("code");
  savedCode.textContent = `Recovery code: ${state.token}:${state.secret}`;
  recoverResult.append(message, code, savedCode, recoveryCheckButton(state, "I have added it"));
}

const recoverResumeForm = document.querySelector("#recover-resume-form");
recoverResumeForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const username = form.querySelector("input[name=username]")?.value.trim();
  const raw = form.querySelector("input[name=code]")?.value.trim() ?? "";
  const [token, secret] = raw.split(":");
  if (!username || !token || !secret || !recoverResult) {
    return;
  }
  const state = {
    username,
    token,
    secret,
    text: "",
    expiresAt: null,
    executeAfter: null
  };
  saveRecovery(state);
  renderRecovery(state);
});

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
      secret: data.verification.secret,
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
  const secret = button.dataset.secret;
  if (!token || !username || !secret || !recoverResult) {
    return;
  }

  button.disabled = true;
  button.textContent = "Checking…";

  try {
    const response = await postJson("/api/recover/check", {
      username,
      token,
      secret,
      turnstileToken: turnstileToken()
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 202) {
      const state = loadRecovery() ?? {
        username,
        token,
        secret,
        text: "",
        expiresAt: null
      };
      state.username = username;
      state.token = token;
      state.secret = secret;
      state.executeAfter = data.executeAfter ?? null;
      saveRecovery(state);
      renderRecovery(state);
      return;
    }
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        clearRecovery();
      }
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
  const revokePush = event.target.closest("[data-revoke-push]");
  if (revokePush) {
    revokePush.disabled = true;
    try {
      const response = await postJson("/api/devices/revoke-push", {
        deviceId: revokePush.dataset.revokePush
      });
      if (!response.ok) {
        throw new Error("revoke_push_failed");
      }
      window.location.reload();
    } catch {
      revokePush.disabled = false;
      announce("Could not remove push for that device.");
    }
    return;
  }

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
      announce("Could not sign out that device.");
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
      announce("Could not sign out all devices.");
    }
  }
});

const purgeForm = document.querySelector("#purge-account");
const purgeDialog = document.querySelector("#purge-dialog");
const purgeConfirm = document.querySelector("#purge-confirm");
const settingsDataStatus = document.querySelector("#settings-data-status");

const closePurgeDialog = () => {
  if (purgeDialog?.open) {
    purgeDialog.close();
  }
};

purgeDialog?.querySelector("[data-close-dialog]")?.addEventListener("click", closePurgeDialog);

purgeDialog?.addEventListener("click", (event) => {
  if (event.target === purgeDialog) {
    closePurgeDialog();
  }
});

purgeForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!settingsDataStatus || !purgeDialog) {
    return;
  }

  if (!purgeDialog.open) {
    purgeDialog.showModal();
  }
});

purgeConfirm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!settingsDataStatus) {
    return;
  }

  closePurgeDialog();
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

async function refreshAuthAction() {
  const action = document.querySelector("#auth-action");
  if (!action) {
    return;
  }
  const settingsLink = document.querySelector("#settings-link");
  const user = await getSessionUser();

  if (settingsLink) {
    settingsLink.hidden = !user;
  }
  if (user && user.verified) {
    action.textContent = "Add a device";
    action.href = "/pair";
  } else if (user) {
    action.textContent = "Get verified";
    action.href = "/claim";
  } else {
    action.textContent = "Log in";
    action.href = "/claim";
  }
}

refreshAuthAction();

async function refreshUnreadBadge() {
  const badge = document.querySelector("#unread-badge");
  if (!badge) {
    return;
  }

  const data = await getSessionProbe();
  if (!data.user) {
    badge.hidden = true;
    return;
  }
  document.querySelector(".home-intro")?.setAttribute("hidden", "");
  const unread = Number(data.unread) || 0;
  badge.textContent = unread > 99 ? "99+" : String(unread);
  badge.hidden = unread === 0;
}

refreshUnreadBadge();

const pushToggle = document.querySelector("#push-toggle");
const pushStatus = document.querySelector("#push-status");

if (pushToggle) {
  const setPushStatus = (message) => {
    if (pushStatus) {
      pushStatus.textContent = message;
    }
  };
  const setPushLabel = (subscribed) => {
    pushToggle.textContent = subscribed ? "Disable push" : "Enable push";
    setTestVisible(subscribed);
  };
  const decodePublicKey = (value) => {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
    return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
  };
  const sameKey = (left, right) =>
    left.length === right.length && left.every((value, index) => value === right[index]);
  let subscribed = pushToggle.dataset.subscribed === "true";
  let pushInteracted = false;

  const initPush = async () => {
    if (isIos && !standalone) {
      const iosPushNote = document.querySelector("#push-ios-install");
      if (iosPushNote) {
        iosPushNote.hidden = false;
      }
      setPushLabel(false);
      pushToggle.textContent = "Install to enable push";
      pushToggle.disabled = true;
      setPushStatus("Install Hack and Chat to enable push notifications.");
      return;
    }

    if (
      !("serviceWorker" in navigator) ||
      !("PushManager" in window) ||
      !("Notification" in window)
    ) {
      setPushStatus("This browser does not support push notifications.");
      pushToggle.disabled = true;
      return;
    }

    setPushLabel(subscribed);
    if (Notification.permission === "denied") {
      setPushStatus("Notifications are blocked in this browser.");
      return;
    }

    try {
      const registration = await navigator.serviceWorker.ready;
      let current = await registration.pushManager.getSubscription();
      if (pushInteracted) {
        return;
      }
      const currentKey = current?.options?.applicationServerKey;
      if (
        current &&
        currentKey &&
        !sameKey(new Uint8Array(currentKey), decodePublicKey(pushToggle.dataset.publicKey))
      ) {
        const endpoint = current.endpoint;
        await current.unsubscribe();
        await postJson("/api/push/unsubscribe", { endpoint });
        current = null;
        subscribed = false;
        setPushLabel(false);
        setPushStatus("Push was reset after a key change. Enable push again.");
        return;
      }
      if (current) {
        setPushStatus(
          subscribed
            ? "This browser is subscribed to push."
            : "This browser is ready to enable push."
        );
      } else {
        if (subscribed) {
          subscribed = false;
          setPushLabel(false);
        }
        setPushStatus("This browser is not subscribed to push.");
      }
    } catch {
      setPushStatus("Could not inspect this browser's push subscription.");
    }
  };

  const pushTest = document.querySelector("#push-test");
  const setTestVisible = (visible) => {
    if (pushTest) {
      pushTest.hidden = !visible;
    }
  };
  pushTest?.addEventListener("click", async () => {
    pushInteracted = true;
    pushTest.disabled = true;
    try {
      const response = await postJson("/api/push/test", {});
      if (!response.ok) {
        throw new Error("test_failed");
      }
      setPushStatus("Test notification queued.");
    } catch {
      setPushStatus("Could not queue a test notification.");
    } finally {
      pushTest.disabled = false;
    }
  });

  pushToggle.addEventListener("click", async () => {
    pushInteracted = true;
    pushToggle.disabled = true;

    if (!subscribed) {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setPushStatus("Notification permission was not granted.");
        pushToggle.disabled = false;
        return;
      }
    }

    try {
      const registration = await navigator.serviceWorker.ready;
      const current = await registration.pushManager.getSubscription();

      if (subscribed) {
        if (!current) {
          setPushStatus("This browser has no subscription to remove. Reload and try again.");
          return;
        }
        const endpoint = current.endpoint;
        await current.unsubscribe();
        await postJson("/api/push/unsubscribe", { endpoint });
        subscribed = false;
        setPushLabel(false);
        setPushStatus("This browser is not subscribed to push.");
        return;
      }

      const subscription =
        current ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodePublicKey(pushToggle.dataset.publicKey)
        }));
      const json = subscription.toJSON();
      const response = await postJson("/api/push/subscribe", {
        endpoint: json.endpoint,
        keys: json.keys
      });
      if (!response.ok) {
        if (response.status === 403) {
          if (!current) {
            await subscription.unsubscribe();
          }
          throw new Error("verification_required");
        }
        throw new Error("subscribe_failed");
      }

      subscribed = true;
      setPushLabel(true);
      setPushStatus("This browser is subscribed to push.");
    } catch (error) {
      setPushStatus(
        error instanceof Error && error.message === "verification_required"
          ? "Verify your profile before enabling push."
          : "Could not update push notifications."
      );
    } finally {
      pushToggle.disabled = false;
    }
  });

  initPush();
}

const commentsSection = document.querySelector("#comments[data-story-id]");
const liveComments = document.querySelector("#live-comments");
const liveMetricQueue = [];
let liveMetricFlushTimer;

const metricBucket = (milliseconds) => {
  if (milliseconds < 100) return "lt100";
  if (milliseconds < 250) return "lt250";
  if (milliseconds < 500) return "lt500";
  if (milliseconds < 1000) return "lt1000";
  if (milliseconds < 3000) return "lt3000";
  if (milliseconds < 10000) return "lt10000";
  if (milliseconds < 60000) return "lt60000";
  if (milliseconds < 180000) return "lt180000";
  if (milliseconds < 300000) return "lt300000";
  return "gte300000";
};

const queueLiveMetric = (event, milliseconds) => {
  liveMetricQueue.push({ event, bucket: metricBucket(milliseconds), count: 1 });
  if (liveMetricQueue.length >= 20) {
    flushLiveMetrics();
  } else {
    window.clearTimeout(liveMetricFlushTimer);
    liveMetricFlushTimer = window.setTimeout(flushLiveMetrics, 30_000);
  }
};

const flushLiveMetrics = () => {
  if (liveMetricQueue.length === 0) {
    return;
  }
  const events = liveMetricQueue.splice(0, 50);
  fetch("/api/live/metrics", {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ events })
  }).catch(() => undefined);
};

if (commentsSection && liveComments && commentsSection.dataset.storyId) {
  const storyId = commentsSection.dataset.storyId;
  let etag = commentsSection.dataset.commentsEtag;
  let lastCommentId = Number(commentsSection.dataset.lastCommentId || 0);
  let lastCommentCreatedAt = Number(commentsSection.dataset.lastCommentCreatedAt || 0);
  let descendants = Number(commentsSection.dataset.descendants || 0);
  let metaTimer;
  let fullTimer;
  let metaInFlight = false;
  let fullInFlight = false;
  let stopped = false;

  const jitter = (milliseconds) => Math.round(milliseconds * (0.8 + Math.random() * 0.4));
  const VISIBLE_META_MS = 90_000;
  const VISIBLE_FULL_MS = 600_000;
  const HIDDEN_META_MS = 600_000;
  const HIDDEN_FULL_MS = 3_600_000;
  const INACTIVITY_MS = 5 * 60_000;
  let inactive = false;
  let inactivityTimer;
  let lastActivityAt = 0;

  const showLiveMessage = (message, action, actionLabel = "Load") => {
    liveComments.hidden = false;
    liveComments.replaceChildren();
    const text = document.createElement("span");
    text.textContent = message;
    const updated = document.createElement("span");
    updated.className = "live-updated";
    updated.textContent = `Updated ${new Date().toLocaleTimeString()}`;
    liveComments.append(text, updated);
    announce(message);
    if (action) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "text-button";
      button.textContent = actionLabel;
      button.setAttribute("aria-label", actionLabel);
      button.addEventListener("click", () => {
        try {
          sessionStorage.setItem("comments-scroll", String(window.scrollY));
          sessionStorage.setItem("comments-focus", "1");
          if (actionLabel === "Load new comments") {
            sessionStorage.setItem(`comments-new-after:${storyId}`, String(lastCommentId));
          }
        } catch {
          // Reload without restoration if storage is unavailable.
        }
        window.location.reload();
      });
      liveComments.append(button);
    }
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "text-button";
    dismiss.textContent = "Dismiss";
    dismiss.setAttribute("aria-label", "Dismiss comment update");
    dismiss.addEventListener("click", () => {
      liveComments.hidden = true;
    });
    liveComments.append(dismiss);
  };

  const scheduleMeta = (delay) => {
    if (stopped || inactive) {
      return;
    }
    window.clearTimeout(metaTimer);
    metaTimer = window.setTimeout(
      pollMeta,
      delay ?? jitter(document.hidden ? HIDDEN_META_MS : VISIBLE_META_MS)
    );
  };

  const scheduleFull = (delay) => {
    if (stopped || inactive) {
      return;
    }
    window.clearTimeout(fullTimer);
    fullTimer = window.setTimeout(
      checkFullTree,
      delay ?? jitter(document.hidden ? HIDDEN_FULL_MS : VISIBLE_FULL_MS)
    );
  };

  const scheduleInactivity = () => {
    window.clearTimeout(inactivityTimer);
    if (stopped || document.hidden) {
      return;
    }
    inactivityTimer = window.setTimeout(() => {
      if (stopped || document.hidden) {
        return;
      }
      inactive = true;
      window.clearTimeout(metaTimer);
      window.clearTimeout(fullTimer);
    }, INACTIVITY_MS);
  };

  const markActive = () => {
    if (stopped || document.hidden) {
      return;
    }
    const now = Date.now();
    if (!inactive && now - lastActivityAt < 5_000) {
      return;
    }
    lastActivityAt = now;
    const wasInactive = inactive;
    inactive = false;
    scheduleInactivity();
    if (wasInactive) {
      window.clearTimeout(metaTimer);
      window.clearTimeout(fullTimer);
      pollMeta();
      scheduleFull();
    }
  };

  const resume = () => {
    if (stopped) {
      return;
    }
    inactive = false;
    lastActivityAt = Date.now();
    window.clearTimeout(metaTimer);
    window.clearTimeout(fullTimer);
    pollMeta();
    scheduleFull();
    scheduleInactivity();
  };

  const retryDelay = (response) => {
    const seconds = Number(response.headers.get("retry-after"));
    return Number.isFinite(seconds) && seconds > 0
      ? Math.min(Math.max(seconds * 1000, 30_000), 3_600_000)
      : 60_000;
  };

  const pollMeta = async () => {
    if (stopped || metaInFlight) {
      if (!stopped) {
        scheduleMeta();
      }
      return;
    }
    metaInFlight = true;
    let backoff;
    const metaStarted = performance.now();
    try {
      const response = await fetch(`/api/story/${storyId}/meta`, {
        cache: "no-store",
        signal: AbortSignal.timeout(10_000)
      });
      queueLiveMetric("meta_poll", performance.now() - metaStarted);
      if (!response.ok) {
        backoff = retryDelay(response);
        return;
      }
      if (response.ok) {
        const data = await response.json();
        const nextDescendants = Number(data.descendants || 0);
        if (nextDescendants > descendants) {
          const commentsResponse = await fetch(
            `/api/story/${storyId}/comments?since=${lastCommentId}&sinceTime=${lastCommentCreatedAt}`,
            { cache: "no-store", signal: AbortSignal.timeout(10_000) }
          );
          if (!commentsResponse.ok) {
            backoff = retryDelay(commentsResponse);
            return;
          }
          if (commentsResponse.ok) {
            const comments = await commentsResponse.json();
            const newest = (comments.comments ?? []).reduce(
              (max, comment) => Math.max(max, Number(comment.createdAt) || 0),
              0
            );
            if (newest > 0) {
              queueLiveMetric("new_comment_age", Math.max(0, Date.now() / 1000 - newest) * 1000);
            }
            const unseen = (comments.comments ?? []).filter(
              (comment) => !document.getElementById(`comment-${comment.id}`)
            ).length;
            const count = unseen;
            if (count > 0 || comments.truncated || comments.treeTruncated) {
              showLiveMessage(
                comments.truncated || comments.treeTruncated
                  ? "Many new comments are available."
                  : `${count} new ${count === 1 ? "comment" : "comments"}.`,
                true,
                "Load new comments"
              );
            }
            const returned = Array.isArray(comments.comments) ? comments.comments.length : 0;
            if (count > 0 || comments.truncated || comments.treeTruncated || returned > 0) {
              descendants = nextDescendants;
            }
          }
        }
      }
    } catch {
      // Polling is opportunistic; the next interval retries.
    } finally {
      metaInFlight = false;
      scheduleMeta(backoff);
    }
  };

  const checkFullTree = async () => {
    if (stopped || !etag || fullInFlight) {
      if (!stopped) {
        scheduleFull();
      }
      return;
    }
    fullInFlight = true;
    let backoff;
    const fullStarted = performance.now();
    try {
      const response = await fetch(`/api/story/${storyId}/comments?summary=1`, {
        cache: "no-store",
        headers: { "If-None-Match": etag },
        signal: AbortSignal.timeout(10_000)
      });
      queueLiveMetric("full_check", performance.now() - fullStarted);
      if (response.status === 429 || response.status >= 500) {
        backoff = retryDelay(response);
        return;
      }
      if (response.status === 200) {
        const nextEtag = response.headers.get("ETag");
        if (nextEtag) {
          etag = nextEtag;
        }
        const data = await response.json().catch(() => null);
        const nextLast = Number(data?.lastCommentId ?? 0);
        if (nextLast !== lastCommentId) {
          showLiveMessage(
            nextLast > lastCommentId
              ? "New comments are available."
              : "Comments were edited or deleted.",
            true,
            nextLast > lastCommentId ? "Load new comments" : "Refresh comments"
          );
        }
      }
    } catch {
      // The next interval retries.
    } finally {
      fullInFlight = false;
      scheduleFull(backoff);
    }
  };

  try {
    if (sessionStorage.getItem("comments-focus") === "1") {
      const scrollY = Number(sessionStorage.getItem("comments-scroll") || "0");
      sessionStorage.removeItem("comments-focus");
      sessionStorage.removeItem("comments-scroll");
      window.requestAnimationFrame(() => {
        window.scrollTo(0, scrollY);
        commentsSection.focus({ preventScroll: true });
      });
    }
  } catch {
    // Ignore unavailable session storage.
  }

  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      stopped = false;
      resume();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      resume();
      return;
    }
    inactive = false;
    window.clearTimeout(inactivityTimer);
    scheduleMeta();
    scheduleFull();
  });

  window.addEventListener("pagehide", () => {
    stopped = true;
    window.clearTimeout(metaTimer);
    window.clearTimeout(fullTimer);
    window.clearTimeout(inactivityTimer);
    flushLiveMetrics();
  });

  window.addEventListener("pointerdown", markActive, { passive: true });
  window.addEventListener("keydown", markActive);
  window.addEventListener("touchstart", markActive, { passive: true });
  window.addEventListener("focus", markActive);
  document.addEventListener("scroll", markActive, { passive: true, capture: true });

  scheduleInactivity();
  scheduleMeta();
  scheduleFull();
}
