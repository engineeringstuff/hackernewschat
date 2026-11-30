import { chromium } from "@playwright/test";

const base = process.env.BASE_URL ?? "https://test.hackandchat.com";
const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
await page.goto(`${base}/`);
await page.evaluate(() => navigator.serviceWorker.ready);
await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

const cdp = await browser.newBrowserCDPSession();
const { targetInfos } = await cdp.send("Target.getTargets");
const target = targetInfos.find(
  (entry) => entry.type === "service_worker" && entry.url.endsWith("/sw.js")
);
if (!target) {
  await browser.close();
  console.error("Could not find the /sw.js service-worker target.");
  process.exit(1);
}

const attached = await cdp.send("Target.attachToTarget", {
  targetId: target.targetId,
  flatten: false
});
const sessionId = attached.sessionId;
let nextId = 1;
const pending = new Map();
const scripts = new Map();

cdp.on("Target.receivedMessageFromTarget", ({ sessionId: from, message }) => {
  if (from !== sessionId) return;
  const parsed = JSON.parse(message);
  if (parsed.method === "Debugger.scriptParsed" && parsed.params?.scriptId) {
    scripts.set(parsed.params.scriptId, parsed.params.url ?? "");
  }
  if (parsed.id && pending.has(parsed.id)) {
    pending.get(parsed.id)(parsed);
    pending.delete(parsed.id);
  }
});

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, (message) => {
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    });
    cdp
      .send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id, method, params })
      })
      .catch(reject);
  });
}

await send("Debugger.enable");
await send("Profiler.enable");
await send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
await page.goto(`${base}/`);
await page.goto(`${base}/item?id=1`);
await page.waitForLoadState("domcontentloaded");
const coverage = await send("Profiler.takePreciseCoverage");
await send("Profiler.stopPreciseCoverage");
await browser.close();

const byUrl = new Map();
for (const script of coverage.result ?? []) {
  const url = scripts.get(script.scriptId) ?? "";
  if (
    !url.includes("/sw-policy.js") &&
    !url.endsWith("/sw.js") &&
    !url.includes("/sw-version.js") &&
    !url.includes("/sw-paths.js")
  ) {
    continue;
  }
  let total = 0;
  let used = 0;
  for (const fn of script.functions ?? []) {
    for (const range of fn.ranges ?? []) {
      const length = range.endOffset - range.startOffset;
      total += length;
      if (range.count > 0) used += length;
    }
  }
  byUrl.set(url, { bytes: total, used });
}
console.log(JSON.stringify(Object.fromEntries(byUrl), null, 2));
