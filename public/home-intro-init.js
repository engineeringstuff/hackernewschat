(() => {
  try {
    if (localStorage.getItem("hackandchat:home-intro-dismissed") !== "1") {
      return;
    }
  } catch {
    return;
  }
  document.documentElement.dataset.homeIntro = "dismissed";
})();
