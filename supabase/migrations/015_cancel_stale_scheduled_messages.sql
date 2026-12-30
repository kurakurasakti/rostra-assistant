-- One-off cleanup of messages that older app versions left pending. The app now cancels these itself.

-- Orders that are finished or cancelled must not message the customer.
UPDATE scheduled_messages m
SET status = 'dibatalkan'
FROM orders o
WHERE m.order_id = o.id
  AND m.status = 'menunggu'
  AND o.status <> 'aktif';

-- Reminders whose appointment was deleted (the foreign key is SET NULL on delete).
UPDATE scheduled_messages
SET status = 'dibatalkan'
WHERE status = 'menunggu'
  AND message_type = 'pengingat_janji_temu'
  AND appointment_id IS NULL;
