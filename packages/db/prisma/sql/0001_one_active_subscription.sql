-- Partial unique index: one active (pending/active/fup) primary subscription per
-- customer (spec §99 concurrency protection). Applied post-migration.
CREATE UNIQUE INDEX IF NOT EXISTS one_active_subscription
  ON "Subscription"("customerId")
  WHERE status IN ('PENDING', 'ACTIVE', 'FUP');

-- Fast claim scan for the outbox relay.
CREATE INDEX IF NOT EXISTS event_outbox_pending
  ON "EventOutbox"("createdAt") WHERE published = false;
