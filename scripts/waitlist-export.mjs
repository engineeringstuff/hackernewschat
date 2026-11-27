import { execFileSync } from "node:child_process";

const target = process.argv[2] ?? "local";
if (!["local", "staging", "production"].includes(target)) {
  console.error("usage: node scripts/waitlist-export.mjs local|staging|production");
  process.exit(2);
}

const config = target === "local" ? "wrangler.toml" : `wrangler.${target}.toml`;
const locality = target === "local" ? "--local" : "--remote";
const common = ["--binding", "WAITLIST", "--config", config, locality];
const list = JSON.parse(
  execFileSync("npx", ["wrangler", "kv", "key", "list", ...common], {
    encoding: "utf8"
  })
);

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

console.log(`${csvCell("email")},${csvCell("createdAt")}`);
for (const entry of list) {
  const value = execFileSync(
    "npx",
    ["wrangler", "kv", "key", "get", entry.name, "--text", ...common],
    { encoding: "utf8" }
  ).trim();

  try {
    const parsed = JSON.parse(value);
    console.log(`${csvCell(parsed.email)},${csvCell(parsed.createdAt)}`);
  } catch {
    console.log(`${csvCell(value)},`);
  }
}
