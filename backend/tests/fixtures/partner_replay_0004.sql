-- Synthetic leads and events captured through the baseline intake endpoints at schema 0004.
INSERT INTO leads (id, name, email, phone, company, city, inquiry, locale, stage, category, source, created_at, follow_up_at)
VALUES
  (1, 'Legacy inquiry', 'legacy-omitted@example.com', NULL, '', '', '', 'en', 'new', 'other', 'webhook', '2026-12-21 22:22:27.454484+00', NULL),
  (2, 'ريم', NULL, '+971500001234', '', '', 'طلب "عقار"', 'ar', 'new', 'other', 'webhook', '2026-12-21 22:22:27.495194+00', '2025-03-09 12:15:22.123456+00'),
  (3, 'Legacy direct', 'legacy-direct@example.com', NULL, '', '', '', 'en', 'new', 'other', 'webhook', '2026-12-21 22:22:27.51617+00', NULL);

INSERT INTO source_events (id, source, external_id, lead_id, outcome, conflict_ids, created_at, request_fingerprint)
VALUES
  (1, 'webhook', 'historical-omitted', 1, 'created', '[]', '2026-12-21 22:22:27.454484+00', 'c99359a92f3775060a078319f7fb89bdd6c2de581832665141452c5d785f6c23'),
  (2, 'webhook', 'historical-dated', 2, 'created', '[]', '2026-12-21 22:22:27.495194+00', 'efb4ed90d490b855e294c8ebc9a6fa9a302963f1a3f4446fb84cf5183b6ad68b'),
  (3, 'webhook', 'historical-no-fingerprint', 3, 'created', '[]', '2026-12-21 22:22:27.51617+00', NULL);

SELECT pg_catalog.setval('leads_id_seq', 3, true);
SELECT pg_catalog.setval('source_events_id_seq', 3, true);
