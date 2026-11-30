(() => {
  try {
    if (localStorage.getItem("readingMode") !== "on") {
      return;
    }
    if (!window.location.pathname.startsWith("/item")) {
      return;
    }
    document.documentElement.dataset.reading = "on";
  } catch {
    return;
  }
})();
