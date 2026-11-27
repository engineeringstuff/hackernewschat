const encoder = new TextEncoder();

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));

  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function etagFor(value: string): Promise<string> {
  return `"${await sha256Hex(value)}"`;
}

export function etagMatches(request: Request, etag: string): boolean {
  const header = request.headers.get("If-None-Match");
  if (!header) {
    return false;
  }

  return (
    header.trim() === "*" ||
    header
      .split(",")
      .map((value) => value.trim())
      .includes(etag)
  );
}
