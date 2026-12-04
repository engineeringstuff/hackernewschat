# Changelog

## 0.3.5

- Add topic subscriptions: page-1 title classification, story badges, a Topics digest inbox, topic
  push delivery/click attribution, topic retention/export/purge, and staging launch suppression.
- Add clickable topic badges with score tooltips, a topic index and filtered topic pages, badges on
  item/thread pages, digest unsubscribe links, and read-only topic analytics.
- Add `npm run notify:status`, Jev usage/last-classification health signals, and secret-rotation and
  D1 Time Travel drill runbooks.
- Harden topic delivery: enforce digest gap/daily limits, defer circuit-open classifications,
  terminalize skipped digest pushes, attribute fan-out DLQ rows, use bounded cache versions, and
  cache/window topic stats.
- Open-source hygiene: document fork resource setup, calibration key handling, and fixture
  provenance; add license/repository metadata and a direct-dependency license check.
- Add a test-only keyword baseline for calibration transparency; record keyword-vs-Jev results in
  the README and topic design docs. Jev remains the only shipped classifier.
- Add Postmark email alerts with a verified sender and end-to-end delivery coverage.
- Migrate the operating entity to Mirrexa US LLC under Delaware law and record the legal approvals.
- Add the About page, maker attribution, updated product copy, and expanded release documentation.
- Ship story watches, sharing, author muting, collapsible threads, reading mode, settings, iOS PWA
  guidance, and the cache/security hardening completed since 0.3.4.

## 0.3.4

- Add aggregate, identifier-free live-polling latency/new-comment-age telemetry.
- Add the M4 trigger/review gate and 90-day metric retention.

## 0.3.3

- Add M3 cursor/dismiss, comments-window, cap-serialization, unread-sync, and metadata cache tests.
- Make live metadata responses no-store.

## 0.3.2

- Correct live cursor state, ETag cache alignment, cap serialization, and claimed-story retention.
- Keep inbox unread counts synchronized across actions.
- Restore one-year HSTS and make meta responses no-store.

## 0.3.1

- Complete push data export/purge, including push DLQ and one-time click records.
- Enforce push-subscription capacity/rate limits on refresh and reactivation.
- Fix live-banner layout, labels, and live-region announcements.
- Make notification clicks non-blocking and route failed subscription changes to settings.
- Add release/domain/mailbox/community checks and improve M3 cache/test behavior.

## 0.3.0

- M3 live comment polling: meta/incremental updates, conditional ETag checks, hidden-tab backoff,
  overlap handling, load/refresh affordances, and accessible live status.
- M2 Web Push hardening: single-use click attribution, VAPID fingerprint rotation, Queue retries,
  per-device controls, test push, and app-level push DLQ.
- Hack and Chat branding, teal light/dark palette, new SVG/favicon/PWA icons.
- American English standardization across code and documentation.
- GitHub Actions validation, contributor/security/conduct guides, and release/domain runbooks.
