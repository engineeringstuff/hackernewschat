const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const expectedAccountId = process.env.HACKANDCHAT_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN;
const scriptName = process.env.SCRIPT_NAME ?? "hackernewschat-staging";
const minutes = Number(process.env.METRICS_MINUTES ?? 60);

if (!accountId || !expectedAccountId || !apiToken) {
  console.error("Set CLOUDFLARE_ACCOUNT_ID, HACKANDCHAT_ACCOUNT_ID, and CLOUDFLARE_API_TOKEN.");
  process.exit(1);
}

if (accountId !== expectedAccountId) {
  console.error("CLOUDFLARE_ACCOUNT_ID must match HACKANDCHAT_ACCOUNT_ID.");
  process.exit(1);
}

const until = new Date();
const since = new Date(until.getTime() - minutes * 60_000);

const query = `query($accountTag: String!, $scriptName: String!, $since: Time!, $until: Time!) {
  viewer {
    accounts(filter: {accountTag: $accountTag}) {
      workersInvocationsAdaptive(
        limit: 10000
        filter: {scriptName: $scriptName, datetime_geq: $since, datetime_leq: $until}
      ) {
        sum { requests errors subrequests }
        quantiles { cpuTimeP50 cpuTimeP99 }
      }
    }
  }
}`;

const response = await fetch("https://api.cloudflare.com/client/v4/graphql", {
  method: "POST",
  headers: {
    authorization: `Bearer ${apiToken}`,
    "content-type": "application/json"
  },
  body: JSON.stringify({
    query,
    variables: {
      accountTag: accountId,
      scriptName,
      since: since.toISOString(),
      until: until.toISOString()
    }
  })
});

const payload = await response.json();

if (!response.ok || payload.errors?.length) {
  console.error(JSON.stringify(payload, null, 2));
  process.exit(1);
}

const rows = payload.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? [];
const totals = rows.reduce(
  (accumulator, row) => ({
    requests: accumulator.requests + (row.sum?.requests ?? 0),
    errors: accumulator.errors + (row.sum?.errors ?? 0),
    subrequests: accumulator.subrequests + (row.sum?.subrequests ?? 0)
  }),
  { requests: 0, errors: 0, subrequests: 0 }
);
const last = rows[rows.length - 1];

console.log(
  JSON.stringify(
    {
      scriptName,
      windowMinutes: minutes,
      since: since.toISOString(),
      until: until.toISOString(),
      ...totals,
      cpuTimeP50us: last?.quantiles?.cpuTimeP50 ?? null,
      cpuTimeP50ms: last?.quantiles?.cpuTimeP50 == null ? null : last.quantiles.cpuTimeP50 / 1000,
      cpuTimeP99us: last?.quantiles?.cpuTimeP99 ?? null,
      cpuTimeP99ms: last?.quantiles?.cpuTimeP99 == null ? null : last.quantiles.cpuTimeP99 / 1000
    },
    null,
    2
  )
);
