#!/bin/sh
# Students taking questions at the same moment, on a real PostgreSQL 17 in a throwaway Docker container without network.
# Run from the repository root: sh test/question-picker-race.sh   (made-up students only, nothing is kept)
set -e
C=question-picker-race S=11111111-1111-4111-8111-111111111111
docker run -d --rm --name $C --network none --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine -c max_connections=200 >/dev/null
trap 'docker stop $C >/dev/null' EXIT
until docker exec $C psql -h 127.0.0.1 -U postgres -qc 'select 1' >/dev/null 2>&1; do sleep 0.5; done
run() { docker exec -i $C psql -U postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
export PGOPTIONS=
{
  echo "set client_min_messages=warning;
  create role anon;create role authenticated;create role service_role;
  create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as 'select null::uuid';
  create table public.schools(id uuid primary key);insert into public.schools values('$S');
  create table public.students(id uuid not null unique,school_id uuid not null references public.schools(id),admission_number text primary key,name text not null,phone text,status text not null default 'active',class text,section text,unique(school_id,admission_number));
  create table public.student_section_enrollments(school_id uuid,student_id uuid,academic_year text,class text,section text,roll_number text,status text);
  create function public.choice_student_identity(text,text) returns jsonb language sql as 'select null::jsonb';
  create function public.ledger_school_id() returns uuid language sql as 'select null::uuid';
  create function public.has_ledger_access() returns boolean language sql as 'select false';
  create function public.is_ledger_admin() returns boolean language sql as 'select false';
  create schema extensions;create extension pgcrypto schema extensions;"
  for f in 001_sessions 002_student_identity 003_slide_studio_uuid_cloud 004_html_studio_uuid_cloud 008_student_rpc_sessions 009_class_pins_passwords 018_studio_question_picker 018_studio_question_picker seeds/class-8-comparing-quantities; do cat sql/$f.sql; echo; done
  # 1 to 40 are 8A, 41 to 80 are 8B. Every second student has only the class on the student record.
  echo "insert into public.students(id,school_id,admission_number,name,phone,class,section) select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'$S',n,'Made-up '||n,'1','8',case when n<=40 then 'A' else 'B' end from generate_series(1,80) n;
  insert into public.student_section_enrollments select school_id,id,'2026-27','8',section,admission_number,'active' from public.students where admission_number::int%2=0;"
} | run >/dev/null

# Each student lists, then takes 5 of different families. All connections wait for the same second before the take.
# A student whose question was taken asks again from the new list, as the page does.
cat <<'E2' | docker exec -i $C sh -c 'cat > /one.sql'
set client_min_messages=warning;
create function pg_temp.pick(l jsonb,n int) returns jsonb language sql as $$ select coalesce(jsonb_agg(id),'[]') from (select id from
  (select distinct on (e->>'family') e->>'id' id from jsonb_array_elements(l) e order by e->>'family',random()) x order by random() limit n) y $$;
do $$ declare s uuid:=current_setting('my.student')::uuid;c text:=current_setting('my.code');school uuid;r jsonb;ids jsonb;have int:=0;tries int:=0;begin
  select school_id into school from public.students where id=s;
  r:=student_sso_private.studio_question_action(school,s,'question_list',jsonb_build_object('code',c));ids:=pg_temp.pick(r->'questions',5);
  perform pg_sleep(greatest(0,current_setting('my.at')::float-extract(epoch from clock_timestamp())));
  perform set_config('my.ids',ids::text,false);
end $$;
do $$ declare s uuid:=current_setting('my.student')::uuid;c text:=current_setting('my.code');school uuid;r jsonb;ids jsonb:=current_setting('my.ids')::jsonb;have int:=0;tries int:=0;begin
  select school_id into school from public.students where id=s;
  while have<5 and jsonb_array_length(ids)>0 and tries<20 loop
    r:=student_sso_private.studio_question_action(school,s,'question_take',jsonb_build_object('code',c,'ids',ids));
    have:=coalesce(jsonb_array_length(r->'set'->'questions'),0);tries:=tries+1;ids:=pg_temp.pick(coalesce(r->'questions','[]'),5-have);
    commit;
  end loop;
end $$;
E2
for round in 1 2 3; do
  run -c "truncate student_sso_private.studio_question_picks,student_sso_private.studio_question_sets" >/dev/null
  CODE=$(run -c "select student_sso_private.create_question_round('$S',null,'{\"title\":\"Race\",\"minutes\":30}')->>'access_code'")
  for first in 1 41; do
    AT=$(run -c "select extract(epoch from clock_timestamp())+4")
    docker exec -i $C sh -s <<E3
for n in \$(seq $first $((first+39))); do for tab in 1 2; do
  PGOPTIONS="-c my.at=$AT -c my.code=$CODE -c my.student=00000000-0000-4000-8000-\$(printf %012d \$n)" psql -U postgres -v ON_ERROR_STOP=1 -qtA -f /one.sql 2>&1 &
done; done; wait
E3
    run -c "select 'round $round, 8'||case when $first=1 then 'A' else 'B' end||': '||count(*)||' questions taken, '||count(distinct question_id)||' different, '
      ||count(distinct set_id)||' students, '||(select min(c)||' to '||max(c) from (select count(*) c from student_sso_private.studio_question_picks where section_key=case when $first=1 then 'a' else 'b' end group by set_id) x)||' each, '
      ||count(*)-count(distinct (set_id,(select family from student_sso_private.studio_questions q where q.id=question_id)))||' variants twice'
      from student_sso_private.studio_question_picks where section_key=case when $first=1 then 'a' else 'b' end"
  done
done
