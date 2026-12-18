-- CREATE TABLE ignored_commented (id bigint);
CREATE TABLE IF NOT EXISTS orders (
  id bigint PRIMARY KEY,
  status varchar(32)
);

CREATE TABLE public.invoices (
  id bigint PRIMARY KEY,
  total_cents bigint
);

/* CREATE TABLE blocked_by_block_comment (id bigint); */
