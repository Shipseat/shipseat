CREATE TABLE order_statuses (code text PRIMARY KEY);

INSERT INTO order_statuses (code) VALUES ('new'), ('paid'), ('shipped'), ('cancelled');
