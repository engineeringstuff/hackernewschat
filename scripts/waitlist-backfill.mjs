import { readFileSync } from "node:fs";

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const environment = process.argv[2] ?? "staging";

if (!account || !token) {
  console.error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.");
  process.exit(1);
}

const resources = JSON.parse(readFileSync("config/wrangler-resources.json", "utf8"));
const namespace = resources[environment]?.kvId;
if (!namespace) {
  console.error(`No KV namespace configured for ${environment}.`);
  process.exit(1);
}

const base = `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${namespace}`;
const headers = { authorization: `Bearer ${token}` };
const ttl = 365 * 24 * 60 * 60;
const now = Math.floor(Date.now() / 1000);
let cursor = "";
let updated = 0;

do {
  const listUrl = `${base}/keys?limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
  const listResponse = await fetch(listUrl, { headers });
  const list = await listResponse.json();
  if (!list.success) {
    console.error(JSON.stringify(list.errors));
    process.exit(1);
  }

  for (const key of list.result ?? []) {
    if (!key.name.startsWith("waitlist:")) {
      continue;
    }
    const valueResponse = await fetch(`${base}/values/${encodeURIComponent(key.name)}`, {
      headers
    });
    if (!valueResponse.ok) {
      console.error(`Could not read ${key.name}`);
      continue;
    }
    const value = await valueResponse.text();
    let createdAt = now;
    try {
      const parsed = JSON.parse(value);
      if (Number.isFinite(parsed.createdAt)) {
        createdAt = Math.floor(parsed.createdAt / 1000);
      }
    } catch {
      // Keep the default for legacy malformed values.
    }
    const remaining = createdAt + ttl - now;
    if (remaining <= 0) {
      const deleteResponse = await fetch(`${base}/values/${encodeURIComponent(key.name)}`, {
        method: "DELETE",
        headers
      });
      if (deleteResponse.ok) updated += 1;
      continue;
    }
    const putResponse = await fetch(
      `${base}/values/${encodeURIComponent(key.name)}?expiration_ttl=${remaining}`,
      {
        method: "PUT",
        headers: { ...headers, "content-type": "text/plain" },
        body: value
      }
    );
    if (!putResponse.ok) {
      console.error(`Could not update ${key.name}`);
      continue;
    }
    updated += 1;
  }
  cursor = list.result_info?.cursor ?? "";
} while (cursor);

console.log(`Updated ${updated} waitlist keys with a one-year TTL.`);
