# Release checklist

This file tracks the difference between a good staging demo and a public Show HN launch.

## Repository and deployment

- [ ] CI runs validation on pushes and pull requests; currently manual-only because hosted billing
      is unresolved. Deploys stay manual.
- [x] Contributor, security, conduct, issue, and changelog files exist.
- [x] Generated cache/header/version files are checked.
- [ ] Commit and tag the exact revision deployed to staging or production. `eaa08fa` was deployed
      cleanly to both environments; the tag is still pending.
- [x] Load test includes list, item, meta, and comment-summary paths.
- [x] Run `npm run ci` locally before redeploying staging.
- [ ] Hosted CI must be green; GitHub Actions billing currently blocks hosted runs.

Completed approvals (1 December 2026): counsel approved the privacy, terms, security, DMCA, and
content re-display; Mirrexa US LLC and Delaware jurisdiction confirmed; real-browser Turnstile
completed. DMCA agent registration and mailbox aliases remain.

- [x] Configure Postmark email alerts: server token stored in staging/production, verified sender
      `alerts@hackandchat.com`, and a delivered test message to `matt.johnson@mirrexa.ai`.
- [x] Deploy the email-alert code and trigger an end-to-end alert. The staging alert was delivered
      to `matt.johnson@mirrexa.ai`; production runs the same build and Postmark configuration.

## Domain and mail

- [x] Register/attach `hackandchat.com` to Cloudflare and update nameservers.
- [x] Confirm the production custom-domain route works.
- [x] Verify A/AAAA and MX records with `npm run check:domain`.
- [x] Configure `hello@`, `security@`, `abuse@`, and `dmca@`; confirm mailbox delivery manually.
- [x] Move `security.txt` canonical/policy URLs to `https://hackandchat.com`.

## Live product validation

- [ ] Real Chrome, Firefox, Safari, Android, and installed iOS/iPadOS push delivery.
- [ ] Alert, unsubscribe, logout, recovery, and 404/410 lifecycle on a real provider.
- [x] Real-browser Turnstile challenge completion (confirmed 1 December 2026).
- [ ] Service-worker notificationclick and subscription-change behavior.
- [x] Public demo works without login; claiming is optional.

## Legal and launch

- [x] Counsel review of privacy, terms, security, DMCA, and content re-display (approved
      1 December 2026).
- [ ] DMCA agent registration and published postal/telephone details.
- [ ] Mailboxes monitored and response procedure tested; route `abuse@` and `dmca@` to `hello@`.
- [ ] Recorded public-launch go/no-go.

Missing domain, mail, live-provider, Turnstile, and legal items are external blockers, not code
bugs. Do not post the project as a finished public service until they are closed.

## Non-blocking follow-ups

- Optional comment-permalink live polling.
- WebSocket M4 only if polling cost/latency proves insufficient.
- Provider-specific paging and a push-delivery dashboard.
- Per-session polling rate limits for shared NATs.
- Line coverage for `public/app.js` and `public/sw.js`.
- Automated real-browser notificationclick/pushsubscriptionchange tests.
