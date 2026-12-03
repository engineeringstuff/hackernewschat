(() => {
  try {
    if (localStorage.getItem("hackandchat:site-notice-dismissed") !== "1") {
      return;
    }
  } catch {
    return;
  }
  document.documentElement.dataset.siteNotice = "dismissed";
})();
