-- Library Tracker: let librarians find students to issue a loan to. Apply after 013. The migration runner supplies
-- the transaction. Safe to run twice. Additive: one new function, no table, policy or row changes.
--
-- Why: 013 lets a librarian (app_access app 'library', role librarian/admin/super_admin) manage the library tables,
-- but public.students stays behind the Ledger's RLS, so a library-only librarian sees no students and cannot pick
-- one for a loan. Instead of a new select policy on public.students (which would expose every column, including
-- phone and father_name), this adds one SECURITY DEFINER search that returns only what a loan needs.
--
-- public.library_find_students(p_query text, p_limit int default 20)
--   Caller: the same people as public.has_library_access() (013). Everyone else gets 42501.
--   Returns: id, admission_number, name, class, section, roll_number. Never phone, phone_e164, father_name, PINs,
--     passwords or any other column.
--   Rows: only the caller's school (public.ledger_school_id()), only students with status 'active'.
--   Search: case-insensitive; name contains the query, or admission number starts with it. Spaces at the ends
--     are ignored. At least 2 characters (22023 otherwise), except that a library or Ledger admin may send an
--     empty query to list students. Ordered by name, then admission number.
--   p_limit: default 20, at most 50, at least 1 (null means 20).

do $$
begin
  if to_regprocedure('public.has_library_access(uuid)') is null then
    raise exception 'Apply 013_library_books_loans.sql before 014.';
  end if;
  if (select count(*) from pg_attribute a where a.attrelid='public.students'::regclass and not a.attisdropped
        and a.attname in ('id','school_id','admission_number','name','class','section','roll_number','status'))<>8 then
    raise exception '014 needs public.students with id, school_id, admission_number, name, class, section, roll_number and status (Ledger migrations).';
  end if;
end $$;

create or replace function public.library_find_students(p_query text,p_limit int default 20)
returns table(id uuid,admission_number text,name text,class text,section text,roll_number text)
language plpgsql stable security definer set search_path=public,pg_temp as $$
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

revoke all on function public.library_find_students(text,int) from public,anon;
do $$ begin
  if exists(select 1 from pg_roles where rolname='technikh_sso_runtime') then
    revoke all on function public.library_find_students(text,int) from technikh_sso_runtime;
  end if;
  if exists(select 1 from pg_roles where rolname='service_role') then
    revoke all on function public.library_find_students(text,int) from service_role;
  end if;
end $$;
grant execute on function public.library_find_students(text,int) to authenticated;
notify pgrst,'reload schema';
