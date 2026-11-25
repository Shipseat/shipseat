CREATE TABLE events (
  id bigserial PRIMARY KEY,
  event_type text NOT NULL,
  subject text NOT NULL,
  happened_at timestamptz NOT NULL DEFAULT now()
);
