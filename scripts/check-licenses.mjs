import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const allowed = new Set([
  "MIT",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  "MPL-2.0"
]);
let failed = false;

for (const name of Object.keys(pkg.dependencies ?? {})) {
  const file = join("node_modules", name, "package.json");
  if (!existsSync(file)) {
    console.error(`${name}: not installed; run npm install`);
    failed = true;
    continue;
  }
  const dependency = JSON.parse(readFileSync(file, "utf8"));
  const license =
    typeof dependency.license === "string"
      ? dependency.license
      : (dependency.license?.type ?? dependency.licenses?.[0]?.type ?? "");
  const accepted = license
    .split(" OR ")
    .map((value) => value.trim())
    .some((value) => allowed.has(value));
  console.log(`${name}: ${license || "UNKNOWN"}`);
  if (!accepted) {
    console.error(`${name}: unsupported license ${license || "UNKNOWN"}`);
    failed = true;
  }
}

if (failed) {
  process.exit(1);
}
