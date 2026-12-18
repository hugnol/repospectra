-- Initial inventory schema.
CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL
);

CREATE TABLE inventory_items (
    id BIGSERIAL PRIMARY KEY,
    owner_id BIGINT NOT NULL REFERENCES users (id)
);

-- CREATE TABLE commented_table (id INT);
/* CREATE TABLE blocked_table (id INT); */
