INSERT INTO customers (display_name) VALUES ('Sample Customer One'), ('Sample Customer Two');

INSERT INTO products (title, price_cents) VALUES ('Sample Mug', 1200), ('Sample Poster', 800);

INSERT INTO orders (customer_id, status) VALUES (1, 'paid');

INSERT INTO order_lines (order_id, product_id, quantity) VALUES (1, 1, 2);
