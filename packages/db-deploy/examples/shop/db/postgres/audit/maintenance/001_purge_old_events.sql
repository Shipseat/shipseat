DELETE FROM events WHERE happened_at < now() - interval '365 days';
