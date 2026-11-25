-- env: dev,test
-- Shown only in dev and test: a banner so nobody mistakes the demo shop for the real one.
CREATE TABLE site_banner (message text NOT NULL);

INSERT INTO site_banner (message) VALUES ('Demo shop, not real orders');
