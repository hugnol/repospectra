-- Initial inventory schema.
CREATE TABLE users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL
);

CREATE TABLE items (
    id BIGSERIAL PRIMARY KEY,
    owner_id BIGINT NOT NULL REFERENCES users (id)
);

-- CREATE TABLE ignored_commented (id INT);
/* CREATE TABLE blocked_table (id INT); */
