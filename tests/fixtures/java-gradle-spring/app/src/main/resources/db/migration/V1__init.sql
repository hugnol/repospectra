CREATE TABLE IF NOT EXISTS items (
  id bigint PRIMARY KEY,
  name varchar(255)
);

CREATE TABLE inventory_audit (
  id bigint PRIMARY KEY
);
