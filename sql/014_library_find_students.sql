-- Library Tracker: let librarians find students to issue a loan to, show names on existing loans, and show how many
-- students the school has. Apply after 013. The migration runner supplies the transaction. Safe to run twice.
-- Additive: three new functions, no table, policy or row changes.
--
-- Why: 013 lets a librarian (app_access app 'library', role librarian/admin/super_admin) manage the library tables,
-- but public.students stays behind the Ledger's RLS, so a library-only librarian sees no students and cannot pick
-- one for a loan, or see who holds a copy. Instead of a new select policy on public.students (which would expose
-- every column, including phone and father_name), this adds three SECURITY DEFINER functions that return only what a
-- loan (or the dashboard count) needs.
--
-- All three functions: SECURITY DEFINER with search_path '' (like 013). Every table and function of ours is
--   schema-qualified; built-ins (lower, btrim, cardinality, ...) come from pg_catalog, which Postgres always
--   searches first. pg_temp is not needed: nothing unqualified names a table, and functions and operators are never
--   looked up in pg_temp.
--   Caller: the same people as public.has_library_access() (013). Everyone else gets 42501.
--   Only the caller's school (public.ledger_school_id()).
--   The two row-returning functions return id, admission_number, name, class, section, roll_number, ordered by
--     name, then admission number. Never phone, phone_e164, father_name, PINs, passwords or any other column.
--   Execute: revoked from public, anon, technikh_sso_runtime and service_role; granted to authenticated.
--
-- public.library_find_students(p_query text, p_limit int default 20)  -- search, for the borrow form
--   Rows: only students with status 'active'.
--   Search: case-insensitive; name contains the query, or admission number starts with it. Spaces at the ends
--     are ignored. At least 2 characters (22023 otherwise), except that a library or Ledger admin may send an
--     empty query to list students.
--   p_limit: default 20, at most 50, at least 1 (null means 20).
--
-- public.library_get_students(p_ids uuid[])  -- look up by id, for names on existing loans and reservations
--   Rows: the listed students of the caller's school, INCLUDING inactive ones, because a loan may belong to a
--     student who has since left. Unknown ids and other schools' ids are silently left out (no error, so nothing
--     leaks about them). Duplicate ids give one row. Null or empty array gives no rows. More than 50 ids: 22023.
--
-- public.library_count_students() returns bigint  -- one number, for the dashboard "Students" count
--   Counts the same students library_find_students can list: the caller's school, status 'active'. No names.

do $$
begin
  if to_regprocedure('public.has_library_access(uuid)') is null then
    raise exception 'Apply 013_library_books_loans.sql before 014.';
  end if;
  if to_regprocedure('public.ledger_school_id()') is null or to_regclass('public.app_access') is null then
    raise exception '014 needs public.ledger_school_id() and public.app_access (Ledger migrations).';
  end if;
  if (select count(*) from pg_attribute a where a.attrelid='public.students'::regclass and not a.attisdropped
        and a.attname in ('id','school_id','admission_number','name','class','section','roll_number','status'))<>8 then
    raise exception '014 needs public.students with id, school_id, admission_number, name, class, section, roll_number and status (Ledger migrations).';
  end if;
  -- create or replace cannot change a return type, so stop with a clear message if an older, different
  -- library_count_students() is already there.
  if exists(select 1 from pg_catalog.pg_proc p where p.oid=to_regprocedure('public.library_count_students()')
              and p.prorettype<>'pg_catalog.int8'::regtype) then
    raise exception 'public.library_count_students() exists with another return type; drop it before applying 014.';
  end if;
end $$;

create or replace function public.library_find_students(p_query text,p_limit int default 20)
returns table(id uuid,admission_number text,name text,class text,section text,roll_number text)
language plpgsql stable security definer set search_path='' as $$
declare
  v_school uuid;v_q text:=lower(btrim(coalesce(p_query,'')));v_limit int:=greatest(1,least(coalesce(p_limit,20),50));
begin
  if not public.has_library_access() then raise exception 'Library access required.' using errcode='42501';end if;
  v_school:=public.ledger_school_id();
  if length(v_q)<2 then
    if v_q<>'' or not exists(select 1 from public.app_access a
        where a.user_id=auth.uid() and a.is_active=true and a.school_id=v_school
          and a.app_name in ('library','ledger') and a.app_role in ('admin','super_admin')) then
      raise exception 'Type at least 2 characters to search for a student.' using errcode='22023';
    end if;
  end if;
  return query
    select s.id,s.admission_number::text,s.name::text,s.class::text,s.section::text,s.roll_number::text
    from public.students s
    where s.school_id=v_school and s.status='active'
      and (v_q='' or strpos(lower(s.name),v_q)>0 or starts_with(lower(s.admission_number),v_q))
    order by lower(s.name),s.admission_number
    limit v_limit;
end $$;

create or replace function public.library_get_students(p_ids uuid[])
returns table(id uuid,admission_number text,name text,class text,section text,roll_number text)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_library_access() then raise exception 'Library access required.' using errcode='42501';end if;
  if coalesce(cardinality(p_ids),0)=0 then return;end if;
  if cardinality(p_ids)>50 then
    raise exception 'Ask for at most 50 students at a time.' using errcode='22023';
  end if;
  -- Inactive students are included on purpose: existing loans may belong to students who have left.
  return query
    select s.id,s.admission_number::text,s.name::text,s.class::text,s.section::text,s.roll_number::text
    from public.students s
    where s.school_id=public.ledger_school_id() and s.id=any(p_ids)
    order by lower(s.name),s.admission_number;
end $$;

create or replace function public.library_count_students()
returns bigint
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_library_access() then raise exception 'Library access required.' using errcode='42501';end if;
  -- Same rows as library_find_students with an empty query: this school, active only.
  return (select count(*) from public.students s
          where s.school_id=public.ledger_school_id() and s.status='active');
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.library_find_students(text,int)','public.library_get_students(uuid[])',
                           'public.library_count_students()'] loop
    execute format('revoke all on function %s from public,anon',f);
    if exists(select 1 from pg_catalog.pg_roles where rolname='technikh_sso_runtime') then
      execute format('revoke all on function %s from technikh_sso_runtime',f);
    end if;
    if exists(select 1 from pg_catalog.pg_roles where rolname='service_role') then
      execute format('revoke all on function %s from service_role',f);
    end if;
    execute format('grant execute on function %s to authenticated',f);
  end loop;
end $$;
notify pgrst,'reload schema';
