import { html } from "hono/html";
import { HN_ORIGIN } from "../shared/config";
import { webPageJsonLd } from "../shared/seo";
import { CONTACT_EMAIL, SITE_NAME } from "../shared/site";
import { documentShell } from "./render";
const SECURITY_EMAIL = "security@hackandchat.com";
const ABUSE_EMAIL = "abuse@hackandchat.com";
const DMCA_EMAIL = "dmca@hackandchat.com";
const CONTACT_URL = `mailto:${CONTACT_EMAIL}`;
const SECURITY_URL = `mailto:${SECURITY_EMAIL}`;
const ABUSE_URL = `mailto:${ABUSE_EMAIL}`;
const DMCA_URL = `mailto:${DMCA_EMAIL}`;
const LEGAL_UPDATED = "3 December 2026";

function legalPage(
  title: string,
  description: string,
  body: string,
  path: string,
  siteOrigin: string
): string {
  return documentShell({
    title: `${title} | ${SITE_NAME}`,
    description,
    body,
    currentPath: path,
    canonicalPath: path,
    siteOrigin,
    jsonLd: webPageJsonLd(siteOrigin, path, title, description)
  });
}

export function renderPrivacyPage(siteOrigin: string, path = "/privacy"): string {
  const body = html`<article class="legal-page">
    <h1>Privacy policy</h1>
    <p class="muted">Last updated ${LEGAL_UPDATED}</p>
    <p>
      Hack and Chat is an unofficial, read-only Hacker News reader operated by
      <strong>Mirrexa US LLC</strong> (“we”, “us”). This policy explains what we collect, why, and
      how to exercise your rights. Contact us at <a href="${CONTACT_URL}">${CONTACT_EMAIL}</a>.
    </p>

    <h2>What we collect</h2>
    <ul>
      <li>
        <strong>Technical logs.</strong> Our host may record IP address, browser/user-agent,
        requested path, referrer, timestamps, and request IDs for security, debugging, and abuse
        prevention. We retain operational logs for up to 30 days unless a longer period is required
        for a security or legal matter.
      </li>
      <li>
        <strong>Local preferences.</strong> Your light/dark theme choice and collapsed comment/reply
        state are stored in your browser's local storage. If you start a verified username recovery,
        the pending recovery proof (username, token, verification text, and recovery secret) is also
        stored locally for up to 25 hours so a reload can complete it; it is cleared on success or
        expiry. Use a private browser profile on shared devices.
      </li>
      <li>
        <strong>Account preferences.</strong> If you link a username, we store reply/story
        notification choices, snippet preference, and muted authors in D1. These preferences are
        retained with the linked username until you delete your account.
      </li>
      <li>
        <strong>Cookies.</strong> Hack and Chat does not use analytics or advertising cookies. If
        you link a username, we set strictly necessary <code>__Host-claim</code> and
        <code>__Host-csrf</code> cookies to keep you signed in and protect writes. Push
        subscriptions are created only if you opt in and include a push endpoint, encryption keys,
        and a device identifier.
      </li>
      <li>
        <strong>Watched and saved threads.</strong> If you watch a story, we store the story id and
        title, the watch start and expiry time, and short-lived deduplication state so we can send
        one batched notification for new comments. Watches expire after 7 days. If you save a story
        for later, we store the story id, title, and save time without a notification schedule;
        saved stories stay until you remove them or delete your account.
      </li>
      <li>
        <strong>Topics.</strong> When topic classification is enabled, we send public story titles
        from page 1 to TypeSafe (Jev) to classify them; we do not send your username, push data, or
        comments. If you subscribe, we store the topic IDs you choose with your linked username and
        the resulting digest state.
      </li>
    </ul>

    <h2>Why we use it</h2>
    <ul>
      <li>To operate, secure, debug, and protect the service (legitimate interests).</li>
      <li>
        To deliver push notifications and batched watched-thread updates after you opt in (consent).
      </li>
      <li>To comply with legal obligations and respond to valid takedown or abuse reports.</li>
    </ul>

    <h2>Sharing and subprocessors</h2>
    <p>
      We use Cloudflare for hosting, storage, and operational logs; Hacker News/Firebase and Algolia
      for public content retrieval; TypeSafe (Jev) for optional topic classification of public story
      titles; browser push services (including Google FCM, Mozilla, Apple, and Microsoft) to deliver
      encrypted notifications; and our email provider for messages you send us. We do not sell
      personal information or share it for cross-context behavioral advertising. These providers may
      process data in other countries under their safeguards and data-processing terms.
    </p>

    <h2>Retention</h2>
    <ul>
      <li>Operational logs: up to 30 days, except where needed for security or legal matters.</li>
      <li>
        Push subscription: disabled after 90 days without a click and deleted 365 days after
        creation or last click, or immediately when you unsubscribe, sign out that device, recover
        access, or delete your account. Click attribution tokens expire after 24 hours and are
        single-use.
      </li>
      <li>
        Verified username links: retained until you use “Delete my account”; signing out removes
        device sessions and that device’s push subscription but does not delete the linked username
        or inbox.
      </li>
      <li>
        Unverified links: deleted after 30 days without activity, or 7 days after the last device is
        removed.
      </li>
      <li>Account preferences, including muted authors: retained until account deletion.</li>
      <li>
        Inbox notifications: 30 days undismissed, 7 days after dismissal; deleted-comment
        revalidation state: 30 days; linked comment/story mappings: 90 days.
      </li>
      <li>
        Watched threads: 7 days from watching; saved stories: until removed or account deletion;
        watch deduplication rows: 8 days; pending digests are deleted when delivered, unwatched, or
        expired.
      </li>
      <li>
        Topic subscriptions: retained with the linked username until you unsubscribe or delete your
        account. Topic digests: 30 days; topic delivery markers: 90 days; pending topic candidates:
        24 hours; topic DLQ: 30 days. Topic classification scores are pruned after stories leave
        page 1 and no longer have a pending notification.
      </li>
      <li>Abuse rate counters: 2 days; operational logs: up to 30 days as described above.</li>
    </ul>

    <h2>Your rights</h2>
    <p>
      Depending on where you live, you may have rights to access, correct, delete, restrict, or
      object to processing, receive a portable copy, or withdraw consent. Contact
      <a href="${CONTACT_URL}">${CONTACT_EMAIL}</a> and we will respond within the period required
      by applicable law. UK residents can complain to the Information Commissioner's Office (<a
        href="https://ico.org.uk"
        rel="noreferrer"
        >ico.org.uk</a
      >); EU residents can contact their local supervisory authority. We do not sell or share
      personal information as those terms are used by the CCPA.
    </p>

    <h2>Security</h2>
    <p>
      We use HTTPS, access controls, minimal collection, and Cloudflare's infrastructure. No
      internet service is completely secure; please do not send sensitive information through the
      abuse forms.
    </p>

    <h2>Children</h2>
    <p>
      The service is not directed to children under 13, and we do not knowingly collect their
      personal information. Contact us if you believe a child has provided information.
    </p>

    <h2>Changes and contact</h2>
    <p>
      We may update this policy as the service changes. The date above will change when we do.
      Privacy questions: <a href="${CONTACT_URL}">${CONTACT_EMAIL}</a>.
    </p>
  </article>`.toString();

  return legalPage(
    "Privacy policy",
    "Privacy policy for Hack and Chat, an unofficial Hacker News reader.",
    body,
    path,
    siteOrigin
  );
}

export function renderTermsPage(siteOrigin: string, path = "/terms"): string {
  const body = html`<article class="legal-page">
    <h1>Terms of use</h1>
    <p class="muted">Last updated ${LEGAL_UPDATED}</p>
    <p>
      These terms govern your use of Hack and Chat, an unofficial read-only Hacker News reader
      operated by <strong>Mirrexa US LLC</strong> By using the service, you agree to them. If you do
      not agree, do not use the service.
    </p>

    <h2>Unofficial service</h2>
    <p>
      We are not affiliated with, endorsed by, or sponsored by Y Combinator or Hacker News. “Hacker
      News” and the Y Combinator name and logo are trademarks of their respective owners. We do not
      use their logos and claim no rights in them.
    </p>

    <h2>Read-only service</h2>
    <p>
      The service displays public Hacker News stories and comments and links to Hacker News for
      posting, voting, replying, and account actions. It does not provide HN accounts and is not a
      substitute for the Hacker News site.
    </p>

    <h2>Content</h2>
    <p>
      Story titles, links, comments, usernames, and other material belong to their original authors
      and/or Hacker News/YC. We do not claim ownership. Content is provided for personal,
      informational use. You may not scrape, bulk-copy, resell, or use the service to build a
      competing archive. If you believe content mirrored here infringes your rights, see the
      <a href="/dmca">DMCA page</a>.
    </p>

    <h2>Acceptable use</h2>
    <ul>
      <li>Do not break the law, infringe rights, harass people, or attempt to identify others.</li>
      <li>Do not bypass rate limits, probe for vulnerabilities, or disrupt the service.</li>
      <li>Do not use the service for spam, bulk marketing, or automated scraping.</li>
      <li>Do not misrepresent an affiliation with Hacker News, Y Combinator, or us.</li>
    </ul>

    <h2>Third-party links</h2>
    <p>
      Links to Hacker News and external articles are provided for convenience. We do not control
      those sites and are not responsible for their content, availability, or terms.
    </p>

    <h2>Availability and disclaimer</h2>
    <p>
      The service is provided “as is” and “as available”, without warranties of any kind to the
      maximum extent permitted by law. We may change, suspend, or discontinue it at any time. We do
      not guarantee completeness, freshness, or uninterrupted access; upstream data may lag or be
      unavailable.
    </p>

    <h2>Limitation of liability</h2>
    <p>
      To the maximum extent permitted by law, Mirrexa US LLC is not liable for indirect, incidental,
      special, consequential, or punitive damages, or for lost data, profits, or opportunities
      arising from your use of the service. Nothing in these terms excludes liability that cannot
      lawfully be excluded.
    </p>

    <h2>Indemnity</h2>
    <p>
      You agree to indemnify Mirrexa US LLC against claims and costs arising from your misuse of the
      service or breach of these terms, to the extent permitted by law.
    </p>

    <h2>Intellectual property and takedowns</h2>
    <p>
      We respond to valid copyright and abuse reports. See the <a href="/dmca">DMCA page</a> and the
      <a href="/security">security page</a> for contacts. We may remove or disable access to
      material and may suspend access to the service.
    </p>

    <h2>Privacy</h2>
    <p>Our <a href="/privacy">privacy policy</a> explains how we handle operational data.</p>

    <h2>Changes and governing law</h2>
    <p>
      We may update these terms; the date above will change. These terms are governed by the laws of
      the State of Delaware, and the courts located in Delaware have exclusive jurisdiction, unless
      mandatory consumer law says otherwise. Questions:
      <a href="${CONTACT_URL}">${CONTACT_EMAIL}</a>.
    </p>
  </article>`.toString();

  return legalPage(
    "Terms of use",
    "Terms of use for Hack and Chat, an unofficial Hacker News reader.",
    body,
    path,
    siteOrigin
  );
}

export function renderSecurityPage(siteOrigin: string, path = "/security"): string {
  const body = html`<article class="legal-page">
    <h1>Security</h1>
    <p class="muted">Last updated ${LEGAL_UPDATED}</p>
    <p>
      Please report suspected vulnerabilities to
      <a href="${SECURITY_URL}">${SECURITY_EMAIL}</a>. Include a description, reproduction steps,
      affected URL, and any relevant logs. Do not include other people's personal data.
    </p>

    <h2>Good-faith research</h2>
    <p>
      We welcome good-faith, non-destructive research on
      <strong>hackandchat.com</strong> (and the current staging deployment) and its APIs. Please do
      not access, modify, or exfiltrate data you do not own; do not test against other users; do not
      disrupt the service; and do not publicly disclose a vulnerability before we have had a
      reasonable chance to fix it. We do not currently operate a paid bug bounty.
    </p>

    <h2>Abuse and takedowns</h2>
    <p>
      Abuse reports: <a href="${ABUSE_URL}">${ABUSE_EMAIL}</a>. Copyright notices: see the
      <a href="/dmca">DMCA page</a>. Hacker News content originates on
      <a href="${HN_ORIGIN}" rel="noreferrer">news.ycombinator.com</a>; reports about the original
      content should also go to Hacker News/YC.
    </p>

    <h2>Out of scope</h2>
    <p>
      Hacker News, Y Combinator, Firebase, Algolia, and Cloudflare infrastructure are outside our
      control. Report issues in those services to their operators.
    </p>
  </article>`.toString();

  return legalPage(
    "Security",
    "Security contact and vulnerability disclosure policy for Hack and Chat.",
    body,
    path,
    siteOrigin
  );
}

export function renderDmcaPage(siteOrigin: string, path = "/dmca"): string {
  const body = html`<article class="legal-page">
    <h1>DMCA and copyright</h1>
    <p class="muted">Last updated ${LEGAL_UPDATED}</p>
    <p>
      Hack and Chat mirrors public Hacker News content. If you believe material available through
      this service infringes your copyright, send a notice to our designated agent:
    </p>
    <p class="address-block">
      <strong>DMCA Designated Agent</strong><br />
      Mirrexa US LLC<br />
      Attn: DMCA Agent<br />
      Contact: <a href="${DMCA_URL}">${DMCA_EMAIL}</a><br />
      Postal address and telephone: available on request by email.
    </p>

    <h2>What to include</h2>
    <p>Under 17 U.S.C. § 512(c)(3), a notice should include:</p>
    <ol>
      <li>Your physical or electronic signature.</li>
      <li>Identification of the copyrighted work claimed to be infringed.</li>
      <li>The URL or other information reasonably sufficient to locate the material.</li>
      <li>Your address, telephone number, and email address.</li>
      <li>
        A statement that you have a good-faith belief the use is not authorized by the owner, its
        agent, or the law.
      </li>
      <li>
        A statement that the information is accurate and, under penalty of perjury, that you are
        authorized to act for the copyright owner.
      </li>
    </ol>

    <h2>What happens next</h2>
    <p>
      We may remove or disable access to the identified material, notify the source where
      appropriate, and maintain a repeat-infringer policy. If you believe material was removed by
      mistake, you may send a counter-notice with the information required by 17 U.S.C. § 512(g).
    </p>

    <h2>Hacker News content</h2>
    <p>
      Many items originate on Hacker News. You may also contact Hacker News/YC through
      <a href="${HN_ORIGIN}" rel="noreferrer">news.ycombinator.com</a>. We are not affiliated with Y
      Combinator or Hacker News.
    </p>
  </article>`.toString();

  return legalPage(
    "DMCA and copyright",
    "Copyright and DMCA contact information for Hack and Chat.",
    body,
    path,
    siteOrigin
  );
}
