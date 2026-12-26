-- Split: first set of tables. Later migrations only add, so the previous app version keeps working.
-- All money is whole paise (bigint). "person" is anyone who can be on a bill, with or without an account.

create table people (
  id uuid primary key,
  name text not null check (length(name) between 1 and 60),
  photo text check (length(photo) < 40000),
  color int not null default 0,
  kind text not null check (kind in ('user', 'guest', 'deleted')),
  created_by uuid references people(id),
  -- SHA-256 of a guest's email, so only the right account can connect to it.
  email_hash text,
  merged_into uuid references people(id),
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key,
  person_id uuid not null unique references people(id),
  google_uid text not null unique,
  email text not null unique,
  email_hash text not null unique,
  upi text,
  setup_done boolean not null default false,
  findable boolean not null default true,
  links_show_upi boolean not null default true,
  settings jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table allowed_emails (
  email_hash text primary key,
  email text not null,
  name text,
  status text not null check (status in ('allowed', 'waiting', 'refused')),
  invited_by uuid references people(id),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create table sessions (
  id uuid primary key,
  token_hash text not null unique,
  user_id uuid not null references users(id) on delete cascade,
  device text not null,
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz
);
create index on sessions (user_id);

create table directory (
  email_hash text primary key,
  person_id uuid not null unique references people(id) on delete cascade
);

create table contacts (
  owner_id uuid not null references people(id),
  person_id uuid not null references people(id),
  created_at timestamptz not null default now(),
  primary key (owner_id, person_id)
);

create table blocks (
  by_person uuid not null references people(id),
  person_id uuid not null references people(id),
  created_at timestamptz not null default now(),
  primary key (by_person, person_id)
);

create table reports (
  id uuid primary key,
  by_person uuid not null references people(id),
  person_id uuid not null references people(id),
  reason text not null,
  created_at timestamptz not null default now(),
  seen_at timestamptz
);

create table groups (
  id uuid primary key,
  name text not null check (length(name) between 1 and 60),
  type text not null check (type in ('travel', 'home', 'party', 'work', 'other')),
  about text,
  owner_id uuid not null references people(id),
  version int not null default 1,
  created_by uuid not null references people(id),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  deleted_at timestamptz
);

create table group_members (
  group_id uuid not null references groups(id),
  person_id uuid not null references people(id),
  status text not null check (status in ('invited', 'active', 'left', 'removed')),
  added_by uuid references people(id),
  added_at timestamptz not null default now(),
  joined_at timestamptz,
  ended_at timestamptz,
  primary key (group_id, person_id)
);
create index on group_members (person_id);

create table invites (
  id uuid primary key,
  code_hash text not null unique,
  from_person uuid not null references people(id),
  person_id uuid references people(id),
  group_id uuid references groups(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  opened_at timestamptz,
  used_by uuid references people(id),
  used_at timestamptz,
  cancelled_at timestamptz
);

create table bills (
  id uuid primary key,
  group_id uuid references groups(id),
  title text not null check (length(title) between 1 and 80),
  total bigint not null check (total > 0 and total <= 999999900),
  date date not null,
  category text not null,
  note text,
  method text not null check (method in ('equal', 'exact', 'percent', 'shares', 'items')),
  -- What was typed for the split, so it can be edited later.
  input jsonb not null default '{}',
  status text not null default 'active' check (status in ('active', 'deleted')),
  version int not null default 1,
  created_by uuid not null references people(id),
  upi_ref text,
  payee text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index on bills (group_id, date desc, created_at desc);
create index on bills (upi_ref) where upi_ref is not null;

create table bill_payers (
  bill_id uuid not null references bills(id),
  person_id uuid not null references people(id),
  amount bigint not null check (amount >= 0),
  position int not null,
  primary key (bill_id, person_id)
);
create index on bill_payers (person_id);

create table bill_shares (
  bill_id uuid not null references bills(id),
  person_id uuid not null references people(id),
  amount bigint not null check (amount >= 0),
  position int not null,
  -- waiting: not answered. accepted. review: accepted before, but the amount changed since.
  reply text not null default 'waiting' check (reply in ('waiting', 'accepted', 'review')),
  reply_version int,
  replied_at timestamptz,
  primary key (bill_id, person_id)
);
create index on bill_shares (person_id);

-- The database itself refuses a bill whose payers or shares do not add up.
create function check_bill_adds_up() returns trigger language plpgsql as $$
declare
  bid uuid;
  t bigint;
begin
  if tg_table_name = 'bills' then bid := new.id;
  elsif tg_op = 'DELETE' then bid := old.bill_id;
  else bid := new.bill_id;
  end if;
  select total into t from bills where id = bid;
  if t is null then return null; end if;
  if t <> coalesce((select sum(amount) from bill_payers where bill_id = bid), 0) then
    raise exception 'payers do not add up' using errcode = 'check_violation';
  end if;
  if t <> coalesce((select sum(amount) from bill_shares where bill_id = bid), 0) then
    raise exception 'shares do not add up' using errcode = 'check_violation';
  end if;
  return null;
end $$;
create constraint trigger bill_adds_up after insert or update of total on bills
  deferrable initially deferred for each row execute function check_bill_adds_up();
create constraint trigger payers_add_up after insert or update or delete on bill_payers
  deferrable initially deferred for each row execute function check_bill_adds_up();
create constraint trigger shares_add_up after insert or update or delete on bill_shares
  deferrable initially deferred for each row execute function check_bill_adds_up();

create table bill_history (
  id uuid primary key,
  bill_id uuid not null references bills(id),
  version int not null,
  by_person uuid not null references people(id),
  what text not null,
  reason text,
  before jsonb,
  after jsonb,
  at timestamptz not null default now()
);
create index on bill_history (bill_id, at);

create table disputes (
  id uuid primary key,
  bill_id uuid not null references bills(id),
  by_person uuid not null references people(id),
  -- A dispute sets that person's part aside. A question does not.
  kind text not null check (kind in ('dispute', 'question')),
  state text not null default 'open' check (state in ('open', 'resolved')),
  opened_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references people(id)
);
create unique index one_open_dispute on disputes (bill_id, by_person) where state = 'open';

create table bill_comments (
  id uuid primary key,
  bill_id uuid not null references bills(id),
  dispute_id uuid references disputes(id),
  by_person uuid not null references people(id),
  text text not null check (length(text) between 1 and 1000),
  at timestamptz not null default now()
);
create index on bill_comments (bill_id, at);

create table payments (
  id uuid primary key,
  from_person uuid not null references people(id),
  to_person uuid not null references people(id),
  amount bigint not null check (amount > 0),
  method text not null check (method in ('upi', 'cash')),
  date date not null,
  note text,
  status text not null check (status in ('pending', 'confirmed', 'rejected', 'cancelled')),
  recorded_by uuid not null references people(id),
  upi_ref text,
  version int not null default 1,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  check (from_person <> to_person)
);
create index on payments (from_person, status);
create index on payments (to_person, status);

-- Which balances a payment covers. Positive lowers what "from" owes "to". Negative clears an opposite balance.
create table payment_parts (
  payment_id uuid not null references payments(id),
  scope text not null,
  group_id uuid references groups(id),
  amount bigint not null check (amount <> 0),
  primary key (payment_id, scope)
);
create index on payment_parts (scope);

create table payment_history (
  id uuid primary key,
  payment_id uuid not null references payments(id),
  by_person uuid not null references people(id),
  what text not null,
  reason text,
  before jsonb,
  after jsonb,
  at timestamptz not null default now()
);
create index on payment_history (payment_id, at);

create table receipts (
  id uuid primary key,
  uploaded_by uuid not null references people(id),
  path text not null,
  mime text not null,
  bytes int not null,
  upi_ref text,
  bill_id uuid references bills(id),
  payment_id uuid references payments(id),
  created_at timestamptz not null default now(),
  removed_at timestamptz
);
create index on receipts (bill_id);
create index on receipts (payment_id);

create table simplify_plans (
  id uuid primary key,
  group_id uuid not null references groups(id),
  -- The payments shown to people.
  transfers jsonb not null,
  -- The ledger lines that turn the old debts into those payments.
  entries jsonb not null,
  applied_by uuid not null references people(id),
  applied_at timestamptz not null default now(),
  undone_by uuid references people(id),
  undone_at timestamptz
);
create index on simplify_plans (group_id);

-- Saved result of the ledger. scope is a group id or 'direct'. Positive: a owes b. a < b always.
create table balances (
  scope text not null,
  a uuid not null references people(id),
  b uuid not null references people(id),
  amount bigint not null check (amount <> 0),
  updated_at timestamptz not null default now(),
  primary key (scope, a, b),
  check (a < b)
);
create index on balances (a);
create index on balances (b);

create table links (
  id uuid primary key,
  code_hash text not null unique,
  kind text not null check (kind in ('bill', 'payment')),
  bill_id uuid references bills(id),
  payment_id uuid references payments(id),
  -- The one person this link speaks for.
  person_id uuid not null references people(id),
  created_by uuid not null references people(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  opened_at timestamptz,
  replied_at timestamptz,
  cancelled_at timestamptz,
  check ((kind = 'bill') = (bill_id is not null) and (kind = 'payment') = (payment_id is not null))
);
create index on links (bill_id);

create table activity (
  id uuid primary key,
  person_id uuid not null references people(id),
  kind text not null,
  -- True while this person still has to do something about it.
  needs_action boolean not null default false,
  by_person uuid references people(id),
  bill_id uuid references bills(id),
  payment_id uuid references payments(id),
  group_id uuid references groups(id),
  data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  read_at timestamptz,
  done_at timestamptz
);
create index on activity (person_id, created_at desc);
create index on activity (person_id) where needs_action and done_at is null;

create table push_tokens (
  token text primary key,
  user_id uuid not null references users(id) on delete cascade,
  session_id uuid not null references sessions(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table mutes (
  person_id uuid not null references people(id),
  target_kind text not null check (target_kind in ('group', 'person')),
  target_id uuid not null,
  primary key (person_id, target_kind, target_id)
);

-- Live updates: one counter per person and the records that changed.
create table feed (
  person_id uuid primary key references people(id),
  rev bigint not null default 0
);
create table feed_items (
  person_id uuid not null references people(id),
  rev bigint not null,
  kind text not null,
  record_id uuid,
  at timestamptz not null default now()
);
create index on feed_items (person_id, rev);

-- Every change from a phone has its own ID, so pressing Save twice saves once.
create table changes (
  id uuid primary key,
  person_id uuid not null references people(id),
  response jsonb,
  created_at timestamptz not null default now()
);

create table rate_limits (
  key text not null,
  bucket bigint not null,
  count int not null default 0,
  primary key (key, bucket)
);

-- Crashes and usage counts. Never names, emails, amounts, UPI IDs or receipt text.
create table app_events (
  id bigint generated always as identity primary key,
  name text not null,
  data jsonb not null default '{}',
  at timestamptz not null default now()
);
create index on app_events (name, at);
