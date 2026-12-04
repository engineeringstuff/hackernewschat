import { absoluteUrl, APP_DESCRIPTION, CONTACT_EMAIL, SITE_DESCRIPTION, SITE_NAME } from "./site";

export interface PublicPage {
  path: string;
  label: string;
  detail: string;
}

export const PUBLIC_PAGES: PublicPage[] = [
  { path: "/", label: "Home", detail: "Top stories with live comment threads." },
  {
    path: "/newest",
    label: "Newest stories",
    detail: "The newest Hacker News stories with live comment threads."
  },
  {
    path: "/ask",
    label: "Ask HN",
    detail: "Ask HN stories with live comment threads."
  },
  {
    path: "/show",
    label: "Show HN",
    detail: "Show HN stories with live comment threads."
  },
  {
    path: "/about",
    label: "About",
    detail: "How username linking works and what notifications it sends."
  },
  { path: "/privacy", label: "Privacy", detail: "Data handling and retention." },
  { path: "/terms", label: "Terms", detail: "Terms of use." },
  { path: "/security", label: "Security", detail: "Vulnerability disclosure." },
  { path: "/dmca", label: "DMCA", detail: "Copyright and DMCA contact." }
];

export const SITEMAP_PATHS = PUBLIC_PAGES.map((page) => page.path);

export const ROBOTS_DISALLOW = [
  "/api/",
  "/notifications",
  "/user",
  "/threads",
  "/settings",
  "/claim",
  "/pair",
  "/recover",
  "/waitlist",
  "/logout"
] as const;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function renderRobots(origin: string): string {
  const lines = [
    "User-agent: *",
    ...ROBOTS_DISALLOW.map((path) => `Disallow: ${path}`),
    "Allow: /",
    `Sitemap: ${absoluteUrl(origin, "/sitemap.xml")}`
  ];
  return `${lines.join("\n")}\n`;
}

export function renderSitemap(origin: string): string {
  const urls = SITEMAP_PATHS.map(
    (path) => `  <url><loc>${escapeXml(absoluteUrl(origin, path))}</loc></url>`
  ).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

export function renderLlmsTxt(origin: string): string {
  const links = PUBLIC_PAGES.map(
    (page) => `- [${page.label}](${absoluteUrl(origin, page.path)}): ${page.detail}`
  ).join("\n");

  return `# ${SITE_NAME}

> ${APP_DESCRIPTION}

## Pages

${links}

## Source

- [GitHub](https://github.com/engineeringstuff/hackernewschat)

## Contact

- ${CONTACT_EMAIL}
`;
}

export function websiteJsonLd(origin: string): Record<string, unknown> {
  const url = absoluteUrl(origin, "/");
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${url}#website`,
        url,
        name: SITE_NAME,
        description: SITE_DESCRIPTION,
        inLanguage: "en",
        publisher: { "@id": `${url}#organization` }
      },
      {
        "@type": "Organization",
        "@id": `${url}#organization`,
        name: SITE_NAME,
        url,
        logo: absoluteUrl(origin, "/icon-512.png"),
        sameAs: ["https://github.com/engineeringstuff/hackernewschat"]
      }
    ]
  };
}

export function webApplicationJsonLd(origin: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: SITE_NAME,
    url: absoluteUrl(origin, "/"),
    applicationCategory: "NewsApplication",
    operatingSystem: "Any",
    description: APP_DESCRIPTION,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    sameAs: ["https://github.com/engineeringstuff/hackernewschat"]
  };
}

export function webPageJsonLd(
  origin: string,
  path: string,
  name: string,
  description: string
): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name,
    url: absoluteUrl(origin, path),
    description,
    isPartOf: { "@type": "WebSite", name: SITE_NAME, url: absoluteUrl(origin, "/") }
  };
}
