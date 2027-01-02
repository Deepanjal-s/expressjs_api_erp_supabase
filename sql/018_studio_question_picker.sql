-- HTML Studio question picker: students choose their own questions, and each question goes to one student.
-- Apply after 008. Safe to run twice. Additive: no existing table or row changes, except that
-- public.student_app_action is redefined with one more branch (htmlstudio question_* actions); the other
-- branches are as in 013. Running 008 or 013 again removes that branch: run this file again after them.
--
-- Tables (private: no API role can read or write them, students only reach them through the actions below)
--   studio_questions          the questions with their tags and answers
--   studio_question_picks     who took which question. At most one open row per question and scope.
--   studio_question_settings  one optional row per school. Without a row the defaults below apply.
--
-- Defaults, and how to change them for a school (no code change, works at once):
--   unique_per = 'school'  a question goes to one student in the whole school ('section': one in each section)
--   max_open   = 5         questions a student may hold that are not turned in yet
--     insert into student_sso_private.studio_question_settings(school_id,unique_per,max_open)
--       values('<school id>','section',3)
--       on conflict(school_id) do update set unique_per=excluded.unique_per,max_open=excluded.max_open;
--
-- Student actions (app htmlstudio). One call each:
--   question_list   {}              {questions, total, mine, max_open}. Random order, tags and text only, no answers.
--   question_take   {ids}           {taken, unavailable, over_limit, max_open}
--   question_submit {id, answer}    the question with correct, right_answer and explanation. Only the first answer counts.
--
-- Staff (SQL Editor, no API role may call these)
--   select student_sso_private.import_studio_questions('<school id>','[...]');   adds or updates questions by ref
--   select student_sso_private.release_studio_question('<school id>','<ref>');   frees a question, the old row stays
do $$ begin
  if to_regprocedure('student_sso_private.rpc_live_session(text)') is null then
    raise exception 'Apply 008_student_rpc_sessions.sql before 018.';
  end if;
end $$;

create table if not exists student_sso_private.studio_questions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id),
  ref text not null check (ref ~ '^[a-z0-9][a-z0-9-]{0,99}$'),
  class text not null check (btrim(class)<>'' and length(class)<=40),
  subject text not null check (btrim(subject)<>'' and length(subject)<=100),
  chapter text not null check (btrim(chapter)<>'' and length(chapter)<=200),
  topic text not null check (btrim(topic)<>'' and length(topic)<=200),
  subtopic text not null check (btrim(subtopic)<>'' and length(subtopic)<=200),
  difficulty smallint not null check (difficulty between 1 and 3),
  type text not null check (type in ('mcq','fib','tf','code')),
  title text not null check (btrim(title)<>'' and length(title)<=200),
  question text not null check (btrim(question)<>'' and length(question)<=4000),
  options jsonb,
  -- HTML shown with the question. For fib it has the gaps [blank1], [blank2], ...; for code it is the starting page.
  template text check (length(template)<=50000),
  -- mcq: index of the right option, from 0. tf: true or false. fib: for each gap a list of accepted texts.
  -- code: null, because a person has to look at the page.
  answer jsonb,
  explanation text not null default '' check (length(explanation)<=4000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (school_id,ref),
  unique (school_id,id),
  constraint studio_questions_answer_fits check (coalesce(case type
    when 'mcq' then jsonb_typeof(options)='array' and jsonb_typeof(answer)='number'
      and answer in ('0','1','2','3','4','5') and jsonb_array_length(options) between 2 and 6
      and (answer#>>'{}')::int<jsonb_array_length(options)
    when 'tf' then jsonb_typeof(answer)='boolean'
    when 'fib' then template is not null and jsonb_typeof(answer)='array' and jsonb_array_length(answer) between 1 and 10
    else template is not null and answer is null end,false))
);

create table if not exists student_sso_private.studio_question_picks (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  question_id uuid not null,
  student_id uuid not null references public.students(id),
  -- '' = the whole school, otherwise the section the question was taken in.
  scope text not null default '',
  picked_at timestamptz not null default now(),
  answer jsonb,
  correct boolean,
  submitted_at timestamptz,
  released_at timestamptz,
  foreign key (school_id,question_id) references student_sso_private.studio_questions(school_id,id)
);
-- This index is the rule "one student per question": two students taking it at the same moment cannot both win.
create unique index if not exists studio_question_picks_one
  on student_sso_private.studio_question_picks(school_id,question_id,scope) where released_at is null;
create index if not exists studio_question_picks_student
  on student_sso_private.studio_question_picks(school_id,student_id) where released_at is null;

create table if not exists student_sso_private.studio_question_settings (
  school_id uuid primary key references public.schools(id),
  unique_per text not null default 'school' check (unique_per in ('school','section')),
  max_open integer not null default 5 check (max_open between 1 and 50)
);

alter table student_sso_private.studio_questions enable row level security;
alter table student_sso_private.studio_question_picks enable row level security;
alter table student_sso_private.studio_question_settings enable row level security;
revoke all on student_sso_private.studio_questions,student_sso_private.studio_question_picks,
  student_sso_private.studio_question_settings from public,anon,authenticated,technikh_sso_runtime;

-- "1,200" = "1200", "Rs 50" = "50", "12.50" = "12.5", and spaces and capitals do not matter.
create or replace function student_sso_private.studio_answer_key(p text) returns text
language plpgsql immutable set search_path='' as $$
declare v text:=regexp_replace(lower(coalesce(p,'')),'[\s,₹]','','g');
begin
  v:=regexp_replace(v,'^rs\.?(?=\d)','');
  if v ~ '^-?\d{1,20}(\.\d{1,20})?$' then return trim_scale(v::numeric)::text;end if;
  return v;
end $$;

-- The full question for the student who holds it. The right answer is included only after it was turned in.
create or replace function student_sso_private.studio_question_view(
  q student_sso_private.studio_questions,k student_sso_private.studio_question_picks) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object('id',q.id,'class',q.class,'subject',q.subject,'chapter',q.chapter,'topic',q.topic,'subtopic',q.subtopic,
      'difficulty',q.difficulty,'type',q.type,'title',q.title,'question',q.question,'options',q.options,'template',q.template,
      'submitted_at',k.submitted_at)
    ||case when k.submitted_at is null then '{}'::jsonb else jsonb_build_object('correct',k.correct,'right_answer',q.answer,
      'explanation',q.explanation,'answer',case when q.type='code' then null else k.answer end) end
$$;

create or replace function student_sso_private.studio_question_action(p_school uuid,p_student uuid,p_action text,p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_unique text;v_max integer;v_scope text:='';v_open integer;v_total integer;v_list jsonb;v_id uuid;v_correct boolean;
  v_answer jsonb:=p->'answer';
  v_taken uuid[]:='{}';v_gone uuid[]:='{}';v_over uuid[]:='{}';
  q student_sso_private.studio_questions;k student_sso_private.studio_question_picks;
begin
  perform student_sso_private.require_active_student(p_school,p_student);
  select s.unique_per,s.max_open into v_unique,v_max from student_sso_private.studio_question_settings s where s.school_id=p_school;
  v_unique:=coalesce(v_unique,'school');v_max:=coalesce(v_max,5);
  if v_unique='section' then
    select jsonb_build_array(e.academic_year,e.class,e.section)::text into v_scope from public.student_section_enrollments e
      where e.school_id=p_school and e.student_id=p_student and e.status='active' order by e.academic_year desc,e.class,e.section limit 1;
    v_scope:=coalesce(v_scope,'no section');
  end if;

  if p_action='question_list' then
    with free as materialized (
      select x.* from student_sso_private.studio_questions x where x.school_id=p_school and x.active
        and not exists(select 1 from student_sso_private.studio_question_picks o
          where o.school_id=p_school and o.question_id=x.id and o.released_at is null
            and (v_unique='school' or o.scope in ('',v_scope) or o.student_id=p_student))
    )
    select (select count(*) from free),coalesce(jsonb_agg(jsonb_build_object('id',r.id,'class',r.class,'subject',r.subject,
        'chapter',r.chapter,'topic',r.topic,'subtopic',r.subtopic,'difficulty',r.difficulty,'type',r.type,'title',r.title,
        'question',r.question)),'[]')
      into v_total,v_list from (select * from free order by random() limit 1000) r;
    return jsonb_build_object('questions',v_list,'total',v_total,'max_open',v_max,'mine',coalesce((
      select jsonb_agg(student_sso_private.studio_question_view(m.q,m.k) order by (m.k).submitted_at desc nulls first,(m.k).picked_at)
      from (select x as q,o as k from student_sso_private.studio_question_picks o
        join student_sso_private.studio_questions x on x.school_id=o.school_id and x.id=o.question_id
        where o.school_id=p_school and o.student_id=p_student and o.released_at is null
        order by o.submitted_at desc nulls first limit 200) m),'[]'));

  elsif p_action='question_take' then
    if jsonb_typeof(p->'ids') is distinct from 'array' or jsonb_array_length(p->'ids') not between 1 and 50
      or exists(select 1 from jsonb_array_elements(p->'ids') e where jsonb_typeof(e)<>'string'
        or (e#>>'{}') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') then
      raise exception 'Choose 1 to 50 questions.' using errcode='22023';
    end if;
    -- One take at a time per student, so two open tabs cannot go over the limit.
    perform pg_advisory_xact_lock(hashtextextended('studio_question:'||p_student::text,0));
    select count(*) into v_open from student_sso_private.studio_question_picks o
      where o.school_id=p_school and o.student_id=p_student and o.released_at is null and o.submitted_at is null;
    -- Always in the same order, so two students taking the same questions wait for each other and never block forever.
    for v_id in select distinct e::uuid from jsonb_array_elements_text(p->'ids') e order by 1 loop
      if exists(select 1 from student_sso_private.studio_question_picks o where o.school_id=p_school
          and o.question_id=v_id and o.student_id=p_student and o.released_at is null) then
        v_taken:=v_taken||v_id; -- asked again after a lost reply
      elsif v_open>=v_max then v_over:=v_over||v_id;
      else
        insert into student_sso_private.studio_question_picks(school_id,question_id,student_id,scope)
          select p_school,x.id,p_student,v_scope from student_sso_private.studio_questions x
          where x.school_id=p_school and x.id=v_id and x.active
            and not exists(select 1 from student_sso_private.studio_question_picks o
              where o.school_id=p_school and o.question_id=x.id and o.released_at is null and (v_unique='school' or o.scope=''))
          on conflict do nothing;
        if found then v_open:=v_open+1;v_taken:=v_taken||v_id;else v_gone:=v_gone||v_id;end if;
      end if;
    end loop;
    return jsonb_build_object('max_open',v_max,'unavailable',to_jsonb(v_gone),'over_limit',to_jsonb(v_over),'taken',coalesce((
      select jsonb_agg(student_sso_private.studio_question_view(x,o) order by o.picked_at,x.id)
      from student_sso_private.studio_question_picks o join student_sso_private.studio_questions x on x.school_id=o.school_id and x.id=o.question_id
      where o.school_id=p_school and o.student_id=p_student and o.released_at is null and o.question_id=any(v_taken)),'[]'));

  elsif p_action='question_submit' then
    if coalesce(p->>'id','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      raise exception 'A valid question is required.' using errcode='22023';
    end if;
    select o.* into k from student_sso_private.studio_question_picks o where o.school_id=p_school
      and o.question_id=(p->>'id')::uuid and o.student_id=p_student and o.released_at is null for update;
    if not found then raise exception 'This is not one of your questions.' using errcode='P0002';end if;
    select x.* into strict q from student_sso_private.studio_questions x where x.school_id=p_school and x.id=k.question_id;
    if k.submitted_at is null then
      if not coalesce(case q.type
          when 'mcq' then jsonb_typeof(v_answer)='number' and v_answer::text ~ '^[0-5]$' and (v_answer::text)::int<jsonb_array_length(q.options)
          when 'tf' then jsonb_typeof(v_answer)='boolean'
          when 'fib' then jsonb_typeof(v_answer)='array' and jsonb_array_length(v_answer)=jsonb_array_length(q.answer)
            and not exists(select 1 from jsonb_array_elements(v_answer) e
              where jsonb_typeof(e)<>'string' or btrim(e#>>'{}')='' or length(e#>>'{}')>500)
          else jsonb_typeof(v_answer)='object' and jsonb_typeof(v_answer->'html')='string' and jsonb_typeof(v_answer->'css')='string'
            and jsonb_typeof(v_answer->'js')='string' and octet_length(v_answer::text)<=500000 end,false) then
        raise exception 'Answer the whole question first.' using errcode='22023';
      end if;
      v_correct:=case q.type when 'code' then null when 'fib' then not exists(
          select 1 from jsonb_array_elements_text(v_answer) with ordinality a(txt,n) where not exists(
            select 1 from jsonb_array_elements_text(q.answer->(a.n::int-1)) ok(txt)
            where student_sso_private.studio_answer_key(ok.txt)=student_sso_private.studio_answer_key(a.txt)))
        else v_answer=q.answer end;
      update student_sso_private.studio_question_picks o set answer=v_answer,correct=v_correct,submitted_at=clock_timestamp()
        where o.id=k.id returning o.* into k;
    end if;
    return student_sso_private.studio_question_view(q,k);
  end if;
  raise exception 'Unknown question action.' using errcode='22023';
end $$;

-- p is a list of {ref,class,subject,chapter,topic,subtopic,difficulty,type,title,question,options,template,answer,explanation}.
-- The same ref again updates that question, so a seed file can be run twice. Returns the number of questions.
create or replace function student_sso_private.import_studio_questions(p_school uuid,p jsonb) returns integer
language plpgsql set search_path='' as $$
declare n integer;v_bad text;
begin
  select e->>'ref' into v_bad from jsonb_array_elements(p) e where e->>'type'='fib' and (
    jsonb_typeof(e->'answer') is distinct from 'array'
    or (select count(distinct m[1]) from regexp_matches(e->>'template','\[blank(\d+)\]','g') m)<>jsonb_array_length(e->'answer')
    or exists(select 1 from generate_series(1,jsonb_array_length(e->'answer')) i where position('[blank'||i||']' in e->>'template')=0
      or jsonb_typeof(e->'answer'->(i-1)) is distinct from 'array' or jsonb_array_length(e->'answer'->(i-1))=0)) limit 1;
  if v_bad is not null then raise exception 'Question %: the gaps and the answers do not match.',v_bad;end if;
  insert into student_sso_private.studio_questions as t(school_id,ref,class,subject,chapter,topic,subtopic,difficulty,type,title,
      question,options,template,answer,explanation)
    select p_school,e->>'ref',e->>'class',e->>'subject',e->>'chapter',e->>'topic',e->>'subtopic',(e->>'difficulty')::smallint,e->>'type',
      e->>'title',e->>'question',nullif(e->'options','null'),e->>'template',nullif(e->'answer','null'),coalesce(e->>'explanation','')
    from jsonb_array_elements(p) e
  on conflict(school_id,ref) do update set class=excluded.class,subject=excluded.subject,chapter=excluded.chapter,topic=excluded.topic,
    subtopic=excluded.subtopic,difficulty=excluded.difficulty,type=excluded.type,title=excluded.title,question=excluded.question,
    options=excluded.options,template=excluded.template,answer=excluded.answer,explanation=excluded.explanation;
  get diagnostics n=row_count;
  return n;
end $$;

-- Frees a question, so another student can take it. The old row stays with its answer. Returns how many students held it.
create or replace function student_sso_private.release_studio_question(p_school uuid,p_ref text) returns integer
language plpgsql set search_path='' as $$
declare n integer;
begin
  update student_sso_private.studio_question_picks o set released_at=clock_timestamp()
    from student_sso_private.studio_questions x
    where x.school_id=p_school and x.ref=p_ref and o.school_id=x.school_id and o.question_id=x.id and o.released_at is null;
  get diagnostics n=row_count;
  return n;
end $$;

create or replace function public.student_app_action(session_token text,app text,action text,payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set statement_timeout='30s' as $$
declare v_school uuid;v_student uuid;
begin
  select v.school_id,v.student_id into v_school,v_student from student_sso_private.rpc_live_session(session_token) v;
  if v_student is null then raise exception 'Student session is unavailable.' using errcode='42501';end if;
  if app='slidestudio' then return student_sso_private.slide_studio_student_action(v_school,v_student,action,payload);
  elsif app='htmlstudio' and action in ('question_list','question_take','question_submit') then
    return student_sso_private.studio_question_action(v_school,v_student,action,payload);
  elsif app='htmlstudio' then return student_sso_private.html_studio_student_action(v_school,v_student,action,payload);
  elsif app='levelup' and action in ('activities','activity_template','activity_submit') then
    return student_sso_private.studio_activity_action(v_school,v_student,action,payload);
  elsif app='levelup' then return student_sso_private.levelup_student_action(v_school,v_student,action,payload);
  elsif app='librarytracker' then return student_sso_private.library_student_action(v_school,v_student,action,payload);
  end if;
  raise exception 'Cloud storage for this app is not configured.' using errcode='42883';
exception when serialization_failure then raise exception '%',sqlerrm using errcode='PT409';
end $$;

revoke all on function student_sso_private.studio_answer_key(text),
  student_sso_private.studio_question_view(student_sso_private.studio_questions,student_sso_private.studio_question_picks),
  student_sso_private.studio_question_action(uuid,uuid,text,jsonb),student_sso_private.import_studio_questions(uuid,jsonb),
  student_sso_private.release_studio_question(uuid,text) from public,anon,authenticated,technikh_sso_runtime;
grant execute on function student_sso_private.studio_question_action(uuid,uuid,text,jsonb) to technikh_sso_runtime;
-- create or replace keeps the 008 grants on student_app_action (anon only); restate them in case.
revoke all on function public.student_app_action(text,text,text,jsonb) from public,authenticated,technikh_sso_runtime;
grant execute on function public.student_app_action(text,text,text,jsonb) to anon;
do $$ begin
  if exists(select 1 from pg_roles where rolname='service_role') then
    revoke all on function public.student_app_action(text,text,text,jsonb) from service_role;
  end if;
end $$;
notify pgrst,'reload schema';
