-- Prerequisite: Ledger migrations through 09, including public.schools/students.
-- Run transactionally as a controlled database administrator, not the runtime role.
do $$ begin
  if not exists(select 1 from pg_roles where rolname='technikh_sso_runtime') then
    create role technikh_sso_runtime nologin nosuperuser nocreatedb nocreaterole noinherit;
  end if;
end $$;
alter table public.students add column if not exists phone_e164 text;
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='public.students'::regclass and conname='students_phone_e164_shape') then
    alter table public.students add constraint students_phone_e164_shape check(phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{1,14}$');
  end if;
  if not exists(select 1 from pg_constraint where conrelid='public.students'::regclass and conname='students_school_uuid_unique') then
    alter table public.students add constraint students_school_uuid_unique unique(school_id,id);
  end if;
end $$;
create or replace function student_sso_private.clear_changed_phone() returns trigger
language plpgsql set search_path='' as $$ begin
  if new.phone is distinct from old.phone then new.phone_e164:=null;end if;return new;
end $$;
drop trigger if exists student_sso_clear_changed_phone on public.students;
create trigger student_sso_clear_changed_phone before update of phone on public.students
for each row execute function student_sso_private.clear_changed_phone();

create or replace function student_sso_private.lookup_login_student(p_school uuid,p_admission text)
returns table(id uuid,admission_number text,name text,phone_e164 text)
language sql stable security definer set search_path='' as $$
  select s.id,s.admission_number,s.name,s.phone_e164 from public.students s
  where s.school_id=p_school and s.admission_number=p_admission and s.status='active' limit 2;
$$;
create or replace function student_sso_private.lookup_session_student(p_school uuid,p_student uuid)
returns table(id uuid,admission_number text,name text,phone_e164 text)
language sql stable security definer set search_path='' as $$
  select s.id,s.admission_number,s.name,s.phone_e164 from public.students s
  where s.school_id=p_school and s.id=p_student and s.status='active' limit 2;
$$;
create or replace function student_sso_private.require_active_student(p_school uuid,p_student uuid)
returns void language plpgsql security definer set search_path='' as $$ begin
  perform 1 from public.students s where s.school_id=p_school and s.id=p_student and s.status='active' and s.phone_e164 is not null for share;
  if not found then raise exception 'Student session is unavailable.' using errcode='42501';end if;
end $$;
revoke all on function student_sso_private.clear_changed_phone(),student_sso_private.lookup_login_student(uuid,text),
  student_sso_private.lookup_session_student(uuid,uuid),student_sso_private.require_active_student(uuid,uuid) from public,anon,authenticated;
grant usage on schema student_sso_private to technikh_sso_runtime;
revoke create on schema student_sso_private from technikh_sso_runtime;
grant execute on function student_sso_private.lookup_login_student(uuid,text),student_sso_private.lookup_session_student(uuid,uuid) to technikh_sso_runtime;
grant select,insert,update,delete on student_sso_private.sessions,student_sso_private.rate_limits to technikh_sso_runtime;
drop policy if exists sso_runtime_sessions on student_sso_private.sessions;
create policy sso_runtime_sessions on student_sso_private.sessions for all to technikh_sso_runtime using(true) with check(true);
drop policy if exists sso_runtime_limits on student_sso_private.rate_limits;
create policy sso_runtime_limits on student_sso_private.rate_limits for all to technikh_sso_runtime using(true) with check(true);
-- Legacy sessions are deliberately invalidated during the test-data cutover.
delete from student_sso_private.sessions;
