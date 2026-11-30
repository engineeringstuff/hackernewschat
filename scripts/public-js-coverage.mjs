import { chromium } from "@playwright/test";

const base = process.env.BASE_URL ?? "https://test.hackandchat.com";
const browser = await chromium.launch();
const page = await browser.newPage();
await page.coverage.startJSCoverage({ resetOnNavigation: false });
await page.goto(`${base}/`);
await page.goto(`${base}/item?id=1`);
await page.waitForLoadState("domcontentloaded");
const entries = await page.coverage.stopJSCoverage();
await browser.close();

const app = entries.find((entry) => entry.url.endsWith("/app.js"));
if (!app) {
  console.error("app.js was not loaded");
  process.exit(1);
}

let total = 0;
let used = 0;
for (const fn of app.functions) {
  for (const range of fn.ranges) {
    const length = range.endOffset - range.startOffset;
    total += length;
    if (range.count > 0) {
      used += length;
    }
  }
}

console.log(
  JSON.stringify(
    {
      appJsBytes: total,
      appJsUsedBytes: used,
      appJsApproxLineCoveragePercent: total === 0 ? 0 : Math.round((used / total) * 1000) / 10,
      note: "Page-level Chromium coverage only; service worker coverage is not included."
    },
    null,
    2
  )
);
