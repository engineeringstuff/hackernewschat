import { existsSync, readFileSync, statSync } from "node:fs";

const site = readFileSync("src/shared/site.ts", "utf8");
const description = site.match(/export const SITE_DESCRIPTION =\s*"([^"]+)"/)?.[1];
const ogImage = site.match(/export const DEFAULT_OG_IMAGE = "([^"]+)"/)?.[1];

if (!description || !ogImage) {
  console.error("Could not read SITE_DESCRIPTION or DEFAULT_OG_IMAGE from src/shared/site.ts.");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));
if (manifest.description !== description) {
  console.error("public/manifest.webmanifest description does not match SITE_DESCRIPTION.");
  process.exit(1);
}

for (const [label, file] of [
  ["OG image", `public${ogImage}`],
  ["favicon", "public/favicon.ico"]
]) {
  if (!existsSync(file) || statSync(file).size === 0) {
    console.error(`${label} is missing or empty at ${file}.`);
    process.exit(1);
  }
}
