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
