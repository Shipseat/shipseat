CREATE TABLE event_types (code text PRIMARY KEY);

INSERT INTO event_types (code) VALUES ('order.placed'), ('order.paid'), ('order.shipped');
