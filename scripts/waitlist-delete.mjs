import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const email = (process.argv[2] ?? "").trim().toLowerCase();
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const environment = process.argv[3] ?? "staging";

if (!email || !account || !token) {
  console.error(
    "Usage: CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... npm run waitlist:delete -- email@example.com [staging]"
  );
  process.exit(1);
}

const resources = JSON.parse(readFileSync("config/wrangler-resources.json", "utf8"));
const namespace = resources[environment]?.kvId;
if (!namespace) {
  console.error(`No KV namespace configured for ${environment}.`);
  process.exit(1);
}

const key = `waitlist:${createHash("sha256").update(email).digest("hex")}`;
const response = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${namespace}/values/${encodeURIComponent(key)}`,
  {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` }
  }
);

if (!response.ok) {
  console.error(`Delete failed with status ${response.status}`);
  process.exit(1);
}
console.log(`Deleted ${email} from ${environment} waitlist.`);
