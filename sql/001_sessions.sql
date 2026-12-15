-- Apply with an administrative connection. No roster or application table changes.
create schema if not exists student_sso_private;
revoke all on schema student_sso_private from public, anon, authenticated;
create table if not exists student_sso_private.sessions (
  token_hash text primary key,
  encrypted_data text not null,
  expires_at timestamptz not null
);
create index if not exists student_sso_sessions_expiry on student_sso_private.sessions(expires_at);
create table if not exists student_sso_private.rate_limits (
  bucket_hash text primary key,
  attempts integer not null,
  expires_at timestamptz not null
);
create index if not exists student_sso_limits_expiry on student_sso_private.rate_limits(expires_at);
alter table student_sso_private.sessions enable row level security;
alter table student_sso_private.rate_limits enable row level security;
revoke all on all tables in schema student_sso_private from public, anon, authenticated;
-- Provision a dedicated non-browser DB role for runtime. See README grants.
