import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync("src/shared/version.ts", "utf8");
const renderVersion = source.match(/RENDER_VERSION\s*=\s*"([^"]+)"/)?.[1];
const sanitizerVersion = source.match(/SANITIZER_VERSION\s*=\s*"([^"]+)"/)?.[1];

if (!renderVersion || !sanitizerVersion) {
  console.error("Could not read RENDER_VERSION/SANITIZER_VERSION from src/shared/version.ts.");
  process.exit(1);
}

const appVersion = `${renderVersion}-${sanitizerVersion}`;
const content = `export const APP_VERSION = "${appVersion}";\n`;
const target = "public/sw-version.js";
const swTarget = "public/sw.js";
const policyHash = createHash("sha256")
  .update(readFileSync("public/sw-policy.js", "utf8"))
  .update(readFileSync("public/sw-paths.js", "utf8"))
  .digest("hex")
  .slice(0, 16);
const marker = `// sw-build: ${appVersion} policy-${policyHash}`;
const markerPattern = /^\/\/ sw-build: .*$/m;

if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== content) {
    console.error(
      "public/sw-version.js is out of sync with src/shared/version.ts. Run npm run version:sync."
    );
    process.exit(1);
  }

  const sw = readFileSync(swTarget, "utf8");
  if (!markerPattern.test(sw) || !sw.includes(marker)) {
    console.error(
      "public/sw.js is out of sync with its version/policy marker. Run npm run version:sync."
    );
    process.exit(1);
  }
  console.log("Service-worker cache version and update marker are in sync.");
} else {
  writeFileSync(target, content);
  const sw = readFileSync(swTarget, "utf8");
  const updated = markerPattern.test(sw) ? sw.replace(markerPattern, marker) : `${marker}\n${sw}`;
  writeFileSync(swTarget, updated);
  console.log(`Wrote ${target} and updated ${swTarget} (${appVersion}, policy ${policyHash}).`);
}
