import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync("src/shared/version.ts", "utf8");
const renderVersion = source.match(/RENDER_VERSION\s*=\s*"([^"]+)"/)?.[1];
const sanitizerVersion = source.match(/SANITIZER_VERSION\s*=\s*"([^"]+)"/)?.[1];

if (!renderVersion || !sanitizerVersion) {
  console.error("Could not read RENDER_VERSION/SANITIZER_VERSION from src/shared/version.ts.");
  process.exit(1);
}

const content = `export const APP_VERSION = "${renderVersion}-${sanitizerVersion}";\n`;
const target = "public/sw-version.js";

if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== content) {
    console.error(
      "public/sw-version.js is out of sync with src/shared/version.ts. Run npm run version:sync."
    );
    process.exit(1);
  }
  console.log("Service-worker cache version is in sync.");
} else {
  writeFileSync(target, content);
  console.log(`Wrote ${target} (${renderVersion}-${sanitizerVersion}).`);
}
