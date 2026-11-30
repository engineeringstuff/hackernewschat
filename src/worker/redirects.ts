export function redirectForHost(url: URL, redirectTo?: string): Response | null {
  if (url.hostname === "www.hackandchat.com") {
    const target = new URL(url);
    target.hostname = "hackandchat.com";
    return Response.redirect(target.toString(), 301);
  }

  if (redirectTo) {
    return Response.redirect(`${redirectTo.replace(/\/$/, "")}${url.pathname}${url.search}`, 301);
  }

  return null;
}
