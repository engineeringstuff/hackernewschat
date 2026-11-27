import { readFileSync, writeFileSync } from "node:fs";

const config = JSON.parse(readFileSync("config/security-headers.json", "utf8"));
const lines = ["/*"];

for (const [name, value] of Object.entries(config.global)) {
  lines.push(`  ${name}: ${value}`);
}

for (const [route, headers] of Object.entries(config.routes)) {
  lines.push("", route);
  for (const [name, value] of Object.entries(headers)) {
    lines.push(`  ${name}: ${value}`);
  }
}

const content = `${lines.join("\n")}\n`;
const target = "public/_headers";

if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== content) {
    console.error(
      "public/_headers is out of sync with config/security-headers.json. Run npm run headers:sync."
    );
    process.exit(1);
  }
  console.log("Static security headers are in sync.");
} else {
  writeFileSync(target, content);
  console.log(`Wrote ${target}.`);
}
