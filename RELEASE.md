# Release checklist

This file tracks the difference between a good staging demo and a public Show HN launch.

## Repository and deployment

- [ ] CI runs validation on pushes and pull requests; currently manual-only because hosted billing
      is unresolved. Deploys stay manual.
- [x] Contributor, security, conduct, issue, and changelog files exist.
- [x] Generated cache/header/version files are checked.
- [ ] Commit and tag the exact revision deployed to staging or production.
- [x] Load test includes list, item, meta, and comment-summary paths.
- [x] Run `npm run ci` locally before redeploying staging.
- [ ] Hosted CI must be green; GitHub Actions billing currently blocks hosted runs.
- [ ] Configure `ALERT_WEBHOOK_URL` for production alerts; without it alerts remain Worker logs.
- [ ] Remove legacy `hackernewschat-staging` resources after the redirect grace period if desired.

## Domain and mail

- [x] Register/attach `hackandchat.com` to Cloudflare and update nameservers.
- [x] Confirm the production custom-domain route works.
- [x] Verify A/AAAA and MX records with `npm run check:domain`.
- [x] Configure `hello@`, `security@`, `abuse@`, and `dmca@`; confirm mailbox delivery manually.
- [x] Move `security.txt` canonical/policy URLs to `https://hackandchat.com`.

## Live product validation

- [ ] Real Chrome, Firefox, Safari, Android, and installed iOS/iPadOS push delivery.
- [ ] Alert, unsubscribe, logout, recovery, and 404/410 lifecycle on a real provider.
- [ ] Real-browser Turnstile challenge completion.
- [ ] Service-worker notificationclick and subscription-change behavior.
- [ ] Public demo works without login; claiming is optional.

## Legal and launch

- [ ] Counsel review of privacy, terms, security, DMCA, and content re-display.
- [ ] DMCA agent registration and published postal/telephone details.
- [ ] Mailboxes monitored and response procedure tested.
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
