#!/usr/bin/env node

import { readFileSync } from "node:fs";

const ENDPOINT = process.env.INDEXNOW_ENDPOINT ?? "https://api.indexnow.org/indexnow";
const MAX_URLS = 10_000;
const TIMEOUT_MS = 15_000;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readKey() {
  const fromEnv = process.env.INDEXNOW_KEY?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  const site = readFileSync("src/shared/site.ts", "utf8");
  const match = site.match(/export const INDEXNOW_KEY\s*=\s*"([^"]+)"/);
  if (!match?.[1]) {
    fail("Could not read INDEXNOW_KEY from src/shared/site.ts or the environment.");
  }

  return match[1];
}

function decodeXml(value) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity) => entities[entity]);
}

const key = readKey();
if (!/^[A-Za-z0-9-]{8,128}$/.test(key)) {
  fail(`Invalid IndexNow key: ${key}`);
}

const baseUrl = (process.env.BASE_URL ?? "").replace(/\/+$/, "");
if (!baseUrl) {
  fail("Set BASE_URL to the deployed origin, for example https://hackandchat.com.");
}

let site;
try {
  site = new URL(baseUrl);
} catch {
  fail(`Invalid BASE_URL: ${baseUrl}`);
}
if (site.protocol !== "https:") {
  fail("BASE_URL must use HTTPS.");
}

let sitemap;
try {
  const response = await fetch(`${site.origin}/sitemap.xml`, {
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!response.ok) {
    fail(`Sitemap request failed: ${response.status} ${response.statusText}`);
  }
  sitemap = await response.text();
} catch (error) {
  fail(`Sitemap request failed: ${error instanceof Error ? error.message : String(error)}`);
}

const urls = [
  ...new Set(
    [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => decodeXml(match[1].trim()))
  )
];
if (urls.length === 0) {
  fail("Sitemap did not contain any <loc> URLs.");
}
if (urls.length > MAX_URLS) {
  fail(`Sitemap has ${urls.length} URLs; IndexNow accepts at most ${MAX_URLS}.`);
}

for (const url of urls) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail(`Invalid sitemap URL: ${url}`);
  }
  if (parsed.origin !== site.origin) {
    fail(`Sitemap URL is outside ${site.origin}: ${url}`);
  }
}

const payload = {
  host: site.host,
  key,
  keyLocation: `${site.origin}/${key}.txt`,
  urlList: urls
};

if (process.argv.includes("--dry-run")) {
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

try {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const body = await response.text();
  if (!response.ok) {
    fail(
      `IndexNow submission failed: ${response.status} ${response.statusText}${body ? `\n${body}` : ""}`
    );
  }

  console.log(`IndexNow accepted ${urls.length} URLs for ${site.origin} (${response.status}).`);
  if (body) {
    console.log(body);
  }
} catch (error) {
  fail(`IndexNow submission failed: ${error instanceof Error ? error.message : String(error)}`);
}
