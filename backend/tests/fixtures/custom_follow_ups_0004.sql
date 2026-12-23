-- Synthetic custom deliveries at schema 0004, loaded after partner_replay_0004.sql.
INSERT INTO agents (id, name, email, active) VALUES (1, 'Legacy owner', 'owner@example.com', true);
UPDATE leads SET agent_id = 1 WHERE id = 2;

INSERT INTO activities (lead_id, kind, created_at)
VALUES (2, 'follow_up', '2026-12-21 22:23:00+00');

INSERT INTO notifications (
    id, lead_id, kind, occurrence, recipient, subject, body, status, attempts,
    last_error, created_at, sent_at
)
VALUES
    (1, 2, 'follow_up', '2025-03-09T12:15:22.123456+00:00', 'owner@example.com',
     'Pending custom follow-up', 'Historical message', 'pending', 0,
     NULL, '2026-12-21 22:25:00+00', NULL),
    (2, 2, 'follow_up', '2025-03-09T12:16:00+00:00', 'owner@example.com',
     'Failed custom follow-up', 'Historical message', 'failed', 1,
     'SMTP is offline', '2026-12-21 22:24:00+00', NULL),
    (3, 2, 'follow_up', '2025-03-09T12:17:00+00:00', 'owner@example.com',
     'Sent custom follow-up', 'Historical message', 'sent', 1,
     NULL, '2026-12-21 22:23:00+00', '2026-12-21 22:23:01+00'),
    (4, 2, 'follow_up', '2025-03-09T12:18:00+00:00', 'owner@example.com',
     'Previously cancelled custom follow-up', 'Historical message', 'cancelled', 0,
     NULL, '2026-12-21 22:24:00+00', NULL),
    (5, 2, 'assignment', '', 'owner@example.com',
     'Pending assignment', 'Active message', 'pending', 0,
     NULL, '2026-12-21 22:22:30+00', NULL);

INSERT INTO delivery_attempts (notification_id, status, error, created_at)
VALUES
    (2, 'failed', 'SMTP is offline', '2026-12-21 22:24:01+00'),
    (3, 'sent', NULL, '2026-12-21 22:23:01+00');

SELECT pg_catalog.setval('notifications_id_seq', 5, true);
