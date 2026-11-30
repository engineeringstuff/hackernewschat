import { TTL } from "../shared/config";
import { etagMatches } from "../shared/crypto";
import { RENDER_VERSION, SANITIZER_VERSION } from "../shared/version";

const CACHE_ORIGIN = "https://cache.hackandchat.internal";
const CACHED_AT_HEADER = "X-Cached-At";

export function cacheKey(environment: string, ...parts: (string | number)[]): Request {
  const path = [environment, RENDER_VERSION, SANITIZER_VERSION, ...parts]
    .map((part) => encodeURIComponent(String(part)))
    .join("/");

  return new Request(`${CACHE_ORIGIN}/${path}`);
}

async function readCache(key: Request): Promise<Response | undefined> {
  try {
    return await caches.default.match(key);
  } catch {
    return undefined;
  }
}

async function writeCache(key: Request, response: Response): Promise<void> {
  try {
    await caches.default.put(key, response);
  } catch {
    return;
  }
}

function copyForClient(response: Response, cacheControl: string): Response {
  const headers = new Headers(response.headers);
  headers.delete(CACHED_AT_HEADER);
  headers.set("Cache-Control", cacheControl);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function notModified(response: Response, request?: Request): Response {
  if (!request) {
    return response;
  }

  const etag = response.headers.get("ETag");
  if (!etag || !etagMatches(request, etag)) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  headers.delete("Content-Type");

  return new Response(null, {
    status: 304,
    statusText: "Not Modified",
    headers
  });
}

const keyLocks = new Map<string, Promise<void>>();

async function withKeyLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = keyLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = previous.then(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      })
  );
  keyLocks.set(key, current);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (keyLocks.get(key) === current) {
      keyLocks.delete(key);
    }
  }
}

export async function cachedResponse(
  key: Request,
  ttlSeconds: number,
  load: () => Promise<Response>,
  clientRequest?: Request
): Promise<Response> {
  return withKeyLock(key.url, () => cachedResponseUnlocked(key, ttlSeconds, load, clientRequest));
}

async function cachedResponseUnlocked(
  key: Request,
  ttlSeconds: number,
  load: () => Promise<Response>,
  clientRequest?: Request
): Promise<Response> {
  const cached = await readCache(key);

  if (cached) {
    const cachedAt = Number(cached.headers.get(CACHED_AT_HEADER));
    const age = Number.isFinite(cachedAt) ? Date.now() - cachedAt : Number.POSITIVE_INFINITY;

    if (age < ttlSeconds * 1000) {
      const remaining = Math.max(0, Math.ceil((ttlSeconds * 1000 - age) / 1000));
      return notModified(copyForClient(cached, `public, max-age=${remaining}`), clientRequest);
    }
  }

  let response: Response;
  try {
    response = await load();
  } catch (error) {
    if (cached) {
      const cachedAt = Number(cached.headers.get(CACHED_AT_HEADER));
      const age = Number.isFinite(cachedAt) ? Date.now() - cachedAt : Number.POSITIVE_INFINITY;
      if (age <= (TTL.stale + ttlSeconds) * 1000) {
        return notModified(copyForClient(cached, "no-store"), clientRequest);
      }
    }
    throw error;
  }

  if (!response.ok) {
    return response;
  }

  const cacheControl = response.headers.get("Cache-Control")?.toLowerCase() ?? "";
  if (
    cacheControl.includes("no-store") ||
    cacheControl.includes("private") ||
    response.headers.has("Set-Cookie")
  ) {
    return response;
  }

  const body = await response.arrayBuffer();
  const storedHeaders = new Headers(response.headers);
  storedHeaders.set("Cache-Control", `public, max-age=${TTL.stale}`);
  storedHeaders.set(CACHED_AT_HEADER, String(Date.now()));

  const stored = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: storedHeaders
  });

  await writeCache(key, stored.clone());

  const clientHeaders = new Headers(storedHeaders);
  clientHeaders.set("Cache-Control", `public, max-age=${ttlSeconds}`);
  clientHeaders.delete(CACHED_AT_HEADER);

  return notModified(
    new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: clientHeaders
    }),
    clientRequest
  );
}

export async function cachedJson<T>(
  key: Request,
  ttlSeconds: number,
  load: () => Promise<T>
): Promise<T> {
  const response = await cachedResponse(key, ttlSeconds, async () => {
    const value = await load();
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8"
    };

    if (value === null || value === undefined) {
      headers["cache-control"] = "no-store";
    }

    return new Response(JSON.stringify(value), { headers });
  });

  return (await response.json()) as T;
}
