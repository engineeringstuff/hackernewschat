import { readFileSync, writeFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/sw-public-paths.json", "utf8"));
const prefixes = config.prefixes.map((prefix) => JSON.stringify(prefix)).join(", ");
const content = `export const PUBLIC_PATHS = new Set(${JSON.stringify(config.paths, null, 2)});
export const PUBLIC_PREFIXES = [${prefixes}];
`;
const target = "public/sw-paths.js";

if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== content) {
    console.error("public/sw-paths.js is out of sync. Run npm run paths:sync.");
    process.exit(1);
  }
  console.log("Service-worker public paths are in sync.");
} else {
  writeFileSync(target, content);
  console.log(`Wrote ${target}.`);
}
