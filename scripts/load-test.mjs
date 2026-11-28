const baseUrl = (process.env.BASE_URL ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const totalRequests = Number(process.env.REQUESTS ?? 200);
const concurrency = Number(process.env.CONCURRENCY ?? 20);
const paths = (
  process.env.PATHS ?? "/,/news,/item?id=1,/api/story/1/meta,/api/story/1/comments?summary=1"
)
  .split(",")
  .map((path) => path.trim())
  .filter(Boolean);

const pathStats = new Map();
const statuses = new Map();
let networkErrors = 0;
let nextRequest = 0;

async function worker() {
  for (;;) {
    const index = nextRequest;
    nextRequest += 1;
    if (index >= totalRequests) {
      return;
    }

    const path = paths[index % paths.length];
    const stats = pathStats.get(path) ?? { durations: [], statuses: new Map() };
    pathStats.set(path, stats);
    const started = performance.now();

    try {
      const response = await fetch(`${baseUrl}${path}`);
      await response.arrayBuffer();
      stats.durations.push(performance.now() - started);
      stats.statuses.set(response.status, (stats.statuses.get(response.status) ?? 0) + 1);
      statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1);
    } catch {
      networkErrors += 1;
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));

function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50: sorted[Math.floor(sorted.length * 0.5)] ?? 0,
    p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0
  };
}

const overall = percentiles([...pathStats.values()].flatMap((stats) => stats.durations));

console.log(`base: ${baseUrl}`);
console.log(`requests: ${totalRequests}, concurrency: ${concurrency}, paths: ${paths.join(", ")}`);
console.log(
  `p50: ${overall.p50.toFixed(1)}ms, p95: ${overall.p95.toFixed(1)}ms, network errors: ${networkErrors}`
);
console.log(
  `statuses: ${[...statuses.entries()]
    .sort(([a], [b]) => a - b)
    .map(([status, count]) => `${status}=${count}`)
    .join(", ")}`
);

for (const [path, stats] of pathStats) {
  const timing = percentiles(stats.durations);
  const pathStatuses = [...stats.statuses.entries()]
    .sort(([a], [b]) => a - b)
    .map(([status, count]) => `${status}=${count}`)
    .join(", ");
  console.log(
    `${path}: n=${stats.durations.length}, p50=${timing.p50.toFixed(1)}ms, p95=${timing.p95.toFixed(1)}ms, statuses=${pathStatuses}`
  );
}

if (networkErrors > 0 || [...statuses.keys()].some((status) => status >= 500)) {
  process.exit(1);
}
