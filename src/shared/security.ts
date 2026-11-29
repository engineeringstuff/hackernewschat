import securityHeaders from "../../config/security-headers.json";

export function contentSecurityPolicy(claim: boolean): string {
  const scriptSrc = ["'self'"];
  const connectSrc = ["'self'"];
  const frameSrc: string[] = [];

  if (claim) {
    scriptSrc.push("https://challenges.cloudflare.com");
    connectSrc.push("https://challenges.cloudflare.com");
    frameSrc.push("https://challenges.cloudflare.com");
  }

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    ...(frameSrc.length > 0 ? [`frame-src ${frameSrc.join(" ")}`] : []),
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'"
  ];

  return directives.join("; ");
}

export const BASE_SECURITY_HEADERS: Record<string, string> = securityHeaders.global;
