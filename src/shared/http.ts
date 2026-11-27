export class HttpError extends Error {
  readonly status: number;
  readonly url: string;
  readonly retryable: boolean;

  constructor(status: number, url: string, retryable: boolean) {
    super(`Upstream returned ${status} for ${url}`);
    this.name = "HttpError";
    this.status = status;
    this.url = url;
    this.retryable = retryable;
  }
}

export class ResponseTooLargeError extends Error {
  readonly url: string;
  readonly maxBytes: number;

  constructor(url: string, maxBytes: number) {
    super(`Upstream response from ${url} exceeds ${maxBytes} bytes`);
    this.name = "ResponseTooLargeError";
    this.url = url;
    this.maxBytes = maxBytes;
  }
}

export class FetchBudget {
  private used = 0;

  constructor(private readonly limit: number) {}

  tryConsume(count = 1): boolean {
    if (this.used + count > this.limit) {
      return false;
    }

    this.used += count;
    return true;
  }

  get remaining(): number {
    return this.limit - this.used;
  }
}

export interface FetchTextOptions {
  timeoutMs?: number;
  retries?: number;
  backoffMs?: number;
  maxBytes?: number;
  accept?: string;
}

export interface FetchTextResult {
  text: string;
  response: Response;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readBodyWithLimit(
  response: Response,
  url: string,
  maxBytes?: number
): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array();
  }

  if (maxBytes === undefined) {
    return new Uint8Array(await response.arrayBuffer());
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ResponseTooLargeError(url, maxBytes);
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return buffer;
}

export async function fetchText(
  url: string,
  options: FetchTextOptions = {}
): Promise<FetchTextResult | null> {
  const retries = options.retries ?? 2;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const backoffMs = options.backoffMs ?? 250;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        headers: {
          accept: options.accept ?? "application/json"
        },
        signal: controller.signal
      });

      if (response.status === 404) {
        return null;
      }

      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        await response.body?.cancel();

        if (retryable && attempt < retries) {
          await sleep(backoffMs * 2 ** attempt);
          continue;
        }

        throw new HttpError(response.status, url, retryable);
      }

      const declaredLength = Number(response.headers.get("content-length"));
      if (
        options.maxBytes !== undefined &&
        Number.isFinite(declaredLength) &&
        declaredLength > options.maxBytes
      ) {
        await response.body?.cancel();
        throw new ResponseTooLargeError(url, options.maxBytes);
      }

      const buffer = await readBodyWithLimit(response, url, options.maxBytes);

      return {
        text: new TextDecoder().decode(buffer),
        response
      };
    } catch (error) {
      if (error instanceof HttpError || error instanceof ResponseTooLargeError) {
        throw error;
      }

      if (attempt >= retries) {
        throw error;
      }

      await sleep(backoffMs * 2 ** attempt);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error("unreachable");
}
