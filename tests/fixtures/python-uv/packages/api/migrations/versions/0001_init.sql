-- Initial schema for the inventory API.
CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL
);

CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY,
    action TEXT NOT NULL
);

-- CREATE TABLE ignored_commented (id INTEGER);
/* CREATE TABLE blocked_table (id INTEGER); */
