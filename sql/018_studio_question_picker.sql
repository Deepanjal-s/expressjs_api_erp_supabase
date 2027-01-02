-- HTML Studio question picker: with internet, a student takes up to 5 free questions. Later they are answered without internet.
-- The steps are those of LevelUp's two-OTP mode:
--   1. A teacher makes a round: access code, Start OTP, Submit OTP, minutes.
--   2. Internet on: the student enters the access code, sees the free questions in random order and takes some.
--      The set comes with a salted hash of the Start OTP, so the PC can check that code without internet.
--   3. Internet off, then on again: answering and the upload are in 019.
-- Apply after 009. Safe to run twice. Additive: no existing table or row changes, except that
-- public.student_app_action is redefined with one more branch (htmlstudio question_* actions); the other
-- branches are as in 013. Running 008 or 013 again removes that branch: run this file again after them.
--
-- Tables (private: no API role can read or write them)
--   studio_questions          the questions with tags and answers. Number variants of one question share its family.
--   studio_question_settings  one optional row per school: set_size, the most questions per student and round (5 without a row).
--   studio_question_rounds    what a teacher starts: codes, minutes, and which class and chapter it is for.
--   studio_question_sets      the set of one student in one round, with the times of the PC and of the upload.
--   studio_question_picks     the questions in the sets, with answers and marks.
--
-- Unique rule: studio_question_picks_one. In one class section (school + class + section) a question belongs to
-- one student, in every round, until staff free it. Another section can get the same question.
--
-- One student never gets two variants of the same question, in any round.
--
-- Student actions (app htmlstudio). The school, student, class and section come from the sign-in, never from the page.
--   question_list {code}       {round, size, set, questions}: everything still free in the class section, in random order
--   question_take {code, ids}  {set, size, unavailable, left_out}, and questions again if one was taken by someone else
--   Both can give {problem} instead: code, wrong_class, no_section or uploaded. No right answer is in any of them.
--
-- Staff: public.studio_teacher_questions(action, p) for signed-in school staff, each with their own rounds:
--   create {title, minutes, class?, section?, subject?, chapter?, set_size?}, list, close {id}, sets {id},
--   release {id, student} frees a set that was not uploaded.
-- In the SQL Editor:
--   select student_sso_private.import_studio_questions('<school id>','[...]');             adds or updates questions by ref
--   select student_sso_private.create_question_round('<school id>',null,'{"title":"Test","minutes":30}');
--   select student_sso_private.release_studio_section('<school id>','8','A');               a new year: all questions are free again
do $$ begin
  if to_regprocedure('student_sso_private.student_sections(public.students)') is null then
    raise exception 'Apply 009_class_pins_passwords.sql before 018.';
  end if;
end $$;

create table if not exists student_sso_private.studio_questions (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id),
  ref text not null check (ref ~ '^[a-z0-9][a-z0-9-]{0,99}$'),
  -- A set never has two questions of one family.
  family text not null check (family ~ '^[a-z0-9][a-z0-9-]{0,99}$'),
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

create table if not exists student_sso_private.studio_question_settings (
  school_id uuid primary key references public.schools(id),
  set_size integer not null default 5 check (set_size between 1 and 20)
);

create table if not exists student_sso_private.studio_question_rounds (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id),
  teacher_id uuid,
  title text not null check (btrim(title)<>'' and length(title)<=200),
  access_code text not null check (access_code ~ '^[0-9A-Z]{4,12}$'),
  start_otp text not null check (start_otp ~ '^[0-9]{6}$'),
  submit_otp text not null check (submit_otp ~ '^[0-9]{6}$' and submit_otp<>start_otp),
  minutes integer not null check (minutes between 1 and 300),
  set_size integer check (set_size between 1 and 20),
  -- Empty means all. Without a class a student gets questions of the own class.
  class text,section text,subject text,chapter text,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (school_id,access_code)
);

create table if not exists student_sso_private.studio_question_sets (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id),
  round_id uuid not null references student_sso_private.studio_question_rounds(id),
  student_id uuid not null references public.students(id),
  class_key text not null,
  section_key text not null check (section_key<>''),
  start_salt text not null default replace(gen_random_uuid()::text,'-',''),
  reserved_at timestamptz not null default now(),
  -- From the PC, which had no internet then: when the Start OTP was accepted, and when the answers were locked.
  started_at timestamptz,
  finished_at timestamptz,
  uploaded_at timestamptz,
  released_at timestamptz,
  unique (id,school_id,class_key,section_key)
);
create unique index if not exists studio_question_sets_one
  on student_sso_private.studio_question_sets(round_id,student_id) where released_at is null;
create index if not exists studio_question_sets_student on student_sso_private.studio_question_sets(student_id);

create table if not exists student_sso_private.studio_question_picks (
  set_id uuid not null,
  question_id uuid not null,
  school_id uuid not null,
  class_key text not null,
  section_key text not null,
  place smallint not null,
  answer jsonb,
  correct boolean,
  released_at timestamptz,
  primary key (set_id,question_id),
  -- The section of a pick is always the section of its set.
  foreign key (set_id,school_id,class_key,section_key)
    references student_sso_private.studio_question_sets(id,school_id,class_key,section_key),
  foreign key (school_id,question_id) references student_sso_private.studio_questions(school_id,id)
);
create unique index if not exists studio_question_picks_one
  on student_sso_private.studio_question_picks(school_id,class_key,section_key,question_id) where released_at is null;
create index if not exists studio_question_picks_question on student_sso_private.studio_question_picks(school_id,question_id);

do $$ declare t text;begin
  foreach t in array array['studio_questions','studio_question_settings','studio_question_rounds','studio_question_sets','studio_question_picks'] loop
    execute format('alter table student_sso_private.%I enable row level security',t);
    execute format('revoke all on student_sso_private.%I from public,anon,authenticated,technikh_sso_runtime',t);
  end loop;
end $$;

-- "Class 8", "8 " and "8" are one class; "a" and "A " are one section.
create or replace function student_sso_private.studio_name_key(p text) returns text
language sql immutable set search_path='' as $$
  select regexp_replace(regexp_replace(lower(btrim(coalesce(p,''))),'^(class|section|std\.?)\s+',''),'\s+',' ','g')
$$;

-- "1,200", "1,20,000", "Rs 50", "50/-", "25 %", ".5" and "12.50" are read as numbers; capitals do not matter.
-- "2,5" and "4 0" are not numbers. Hindi and Telugu digits count as digits.
create or replace function student_sso_private.studio_answer_key(p text) returns text
language plpgsql immutable set search_path='' as $$
declare v text:=lower(regexp_replace(btrim(translate(coalesce(p,''),'०१२३४५६७८९౦౧౨౩౪౫౬౭౮౯','01234567890123456789')),'\s+',' ','g'));n text;
begin
  n:=regexp_replace(regexp_replace(v,'^(rs\.?|₹|inr) ?',''),' ?(%|/-|/=|percent|rupees|\.)$','');
  if n ~ '^-?[0-9]{1,3}(,[0-9]{2})*,[0-9]{3}(\.[0-9]{1,20})?$' or n ~ '^-?[0-9]{1,3}(,[0-9]{3})+(\.[0-9]{1,20})?$' then n:=replace(n,',','');end if;
  if n ~ '^-?([0-9]{1,20}(\.[0-9]{1,20})?|\.[0-9]{1,20})$' then return trim_scale(n::numeric)::text;end if;
  return v;
end $$;

-- An answer that is missing or has another shape is wrong, never an error: the student may be unable to change it any more.
create or replace function student_sso_private.studio_answer_right(q student_sso_private.studio_questions,a jsonb) returns boolean
language sql immutable set search_path='' as $$
  select case q.type when 'code' then null
    when 'fib' then coalesce(jsonb_typeof(a)='array' and jsonb_array_length(a)=jsonb_array_length(q.answer) and not exists(
      select 1 from jsonb_array_elements_text(case when jsonb_typeof(a)='array' then a else '[]' end) with ordinality x(txt,n)
      where not exists(select 1 from jsonb_array_elements_text(q.answer->(x.n::int-1)) ok(txt)
        where student_sso_private.studio_answer_key(ok.txt)=student_sso_private.studio_answer_key(x.txt))),false)
    else coalesce(a=q.answer,false) end
$$;

create or replace function student_sso_private.studio_has_family(p_student uuid,p_family text) returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from student_sso_private.studio_question_sets s join student_sso_private.studio_question_picks k on k.set_id=s.id
    join student_sso_private.studio_questions q on q.id=k.question_id where s.student_id=p_student and k.released_at is null and q.family=p_family)
$$;

-- The set as its student gets it. Right answers and explanations are in it only after the upload.
create or replace function student_sso_private.studio_set_view(p_set uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('id',s.id,'title',r.title,'access_code',r.access_code,'minutes',r.minutes,
    'start_salt',s.start_salt,'start_hash',encode(sha256(convert_to(s.start_salt||':'||r.start_otp,'UTF8')),'hex'),
    'server_now',clock_timestamp(),'started_at',s.started_at,'finished_at',s.finished_at,'uploaded_at',s.uploaded_at,
    'questions',(select jsonb_agg(jsonb_build_object('id',q.id,'class',q.class,'subject',q.subject,'chapter',q.chapter,'topic',q.topic,
        'subtopic',q.subtopic,'difficulty',q.difficulty,'type',q.type,'title',q.title,'question',q.question,'options',q.options,'template',q.template)
      ||case when s.uploaded_at is null then '{}'::jsonb else jsonb_build_object('answer',case when q.type='code' then null else p.answer end,
        'answered',p.answer is not null,'correct',p.correct,'right_answer',q.answer,'explanation',q.explanation) end order by p.place)
      from student_sso_private.studio_question_picks p join student_sso_private.studio_questions q on q.id=p.question_id where p.set_id=s.id))
  from student_sso_private.studio_question_sets s join student_sso_private.studio_question_rounds r on r.id=s.round_id where s.id=p_set
$$;

-- The free questions of a round for one student, in random order. No answers.
create or replace function student_sso_private.studio_free_questions(r student_sso_private.studio_question_rounds,p_student uuid,p_class text,p_section text)
returns jsonb language sql volatile set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'family',q.family,'class',q.class,'subject',q.subject,'chapter',q.chapter,'topic',q.topic,
      'subtopic',q.subtopic,'difficulty',q.difficulty,'type',q.type,'title',q.title,'question',q.question) order by random()),'[]')
  from student_sso_private.studio_questions q
  where q.school_id=r.school_id and q.active and student_sso_private.studio_name_key(q.class)=p_class
    and (r.subject is null or q.subject=r.subject) and (r.chapter is null or q.chapter=r.chapter)
    and not exists(select 1 from student_sso_private.studio_question_picks k where k.school_id=r.school_id and k.class_key=p_class
      and k.section_key=p_section and k.question_id=q.id and k.released_at is null)
    and not student_sso_private.studio_has_family(p_student,q.family)
$$;

create or replace function student_sso_private.studio_question_action(p_school uuid,p_student uuid,p_action text,p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  r student_sso_private.studio_question_rounds;s student_sso_private.studio_question_sets;q student_sso_private.studio_questions;
  v_class text;v_section text;v_size integer;v_have integer;v_id uuid;v_gone uuid[]:='{}';v_left uuid[]:='{}';
begin
  perform student_sso_private.require_active_student(p_school,p_student);
  if p_action is null or p_action not in ('question_list','question_take') then raise exception 'Unknown question action.' using errcode='22023';end if;
  if p_action='question_take' and (jsonb_typeof(p->'ids') is distinct from 'array' or jsonb_array_length(p->'ids') not between 1 and 20
      or exists(select 1 from jsonb_array_elements(p->'ids') e where jsonb_typeof(e)<>'string'
        or (e#>>'{}') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')) then
    raise exception 'Choose 1 to 20 questions.' using errcode='22023';
  end if;

  select x.* into r from student_sso_private.studio_question_rounds x
    where x.school_id=p_school and x.access_code=upper(btrim(coalesce(p->>'code','')));
  if not found then return '{"problem":"code"}';end if;
  select x.* into s from student_sso_private.studio_question_sets x where x.round_id=r.id and x.student_id=p_student and x.released_at is null;
  -- A closed round gives no questions, but a student can still get the own set back.
  if s.id is null and r.closed_at is not null then return '{"problem":"code"}';end if;
  if s.id is null then
    select student_sso_private.studio_name_key(x.class),student_sso_private.studio_name_key(x.section) into v_class,v_section
      from public.students t cross join lateral student_sso_private.student_sections(t) x
      where t.school_id=p_school and t.id=p_student order by x.academic_year desc,x.class,x.section limit 1;
    if coalesce(v_class,'')='' or coalesce(v_section,'')='' then return '{"problem":"no_section"}';end if;
    if (r.class is not null and student_sso_private.studio_name_key(r.class)<>v_class)
      or (r.section is not null and student_sso_private.studio_name_key(r.section)<>v_section) then return '{"problem":"wrong_class"}';end if;
  else v_class:=s.class_key;v_section:=s.section_key;end if;
  v_size:=coalesce(r.set_size,(select c.set_size from student_sso_private.studio_question_settings c where c.school_id=p_school),5);

  if p_action='question_take' then
    -- Two locks, always in this order: one take at a time per student (two tabs, or two rounds), then per section.
    -- Without the second one the unique index would still refuse a repeat, but students would wait for each other in any order.
    perform pg_advisory_xact_lock(hashtextextended('studio_question_student:'||p_student::text,0));
    perform pg_advisory_xact_lock(hashtextextended('studio_question:'||jsonb_build_array(p_school,v_class,v_section)::text,0));
    select x.* into s from student_sso_private.studio_question_sets x where x.round_id=r.id and x.student_id=p_student and x.released_at is null for update;
    if s.uploaded_at is not null then return '{"problem":"uploaded"}';end if;
    v_have:=(select count(*) from student_sso_private.studio_question_picks k where k.set_id=s.id);
    for v_id in select e::uuid from jsonb_array_elements_text(p->'ids') with ordinality x(e,n) group by 1 order by min(n) loop
      continue when exists(select 1 from student_sso_private.studio_question_picks k where k.set_id=s.id and k.question_id=v_id); -- a lost reply
      select x.* into q from student_sso_private.studio_questions x where x.school_id=p_school and x.id=v_id and x.active
        and student_sso_private.studio_name_key(x.class)=v_class and (r.subject is null or x.subject=r.subject) and (r.chapter is null or x.chapter=r.chapter);
      if not found or r.closed_at is not null or exists(select 1 from student_sso_private.studio_question_picks k where k.school_id=p_school
          and k.class_key=v_class and k.section_key=v_section and k.question_id=v_id and k.released_at is null) then
        v_gone:=v_gone||v_id;
      elsif v_have>=v_size or student_sso_private.studio_has_family(p_student,q.family) then
        v_left:=v_left||v_id; -- the set is full, or the student has another variant of this question
      else
        if s.id is null then
          insert into student_sso_private.studio_question_sets(school_id,round_id,student_id,class_key,section_key)
            values(p_school,r.id,p_student,v_class,v_section) returning * into s;
        end if;
        v_have:=v_have+1;
        insert into student_sso_private.studio_question_picks(set_id,question_id,school_id,class_key,section_key,place)
          values(s.id,v_id,p_school,v_class,v_section,v_have);
      end if;
    end loop;
    return jsonb_build_object('size',v_size,'set',student_sso_private.studio_set_view(s.id),'unavailable',to_jsonb(v_gone),'left_out',to_jsonb(v_left))
      ||case when cardinality(v_gone)>0 then jsonb_build_object('questions',case when r.closed_at is null
        then student_sso_private.studio_free_questions(r,p_student,v_class,v_section) else '[]' end) else '{}' end;
  end if;

  return jsonb_build_object('round',r.title,'size',v_size,'set',student_sso_private.studio_set_view(s.id),'questions',
    case when s.uploaded_at is null and r.closed_at is null then student_sso_private.studio_free_questions(r,p_student,v_class,v_section) else '[]' end);
end $$;

-- p is a list of {ref,family,class,subject,chapter,topic,subtopic,difficulty,type,title,question,options,template,answer,explanation}.
-- The same ref again updates that question, so a seed file can be run twice. A question that a student has got can only
-- get new tags: its text and answer stay as the student saw them. Returns the number of questions.
create or replace function student_sso_private.import_studio_questions(p_school uuid,p jsonb) returns integer
language plpgsql set search_path='' as $$
declare n integer;v_bad text;
begin
  select e->>'ref' into v_bad from jsonb_array_elements(p) e where e->>'type'='fib' and (
    jsonb_typeof(e->'answer') is distinct from 'array'
    or (select count(distinct m[1]) from regexp_matches(e->>'template','\[blank([0-9]+)\]','g') m)<>jsonb_array_length(e->'answer')
    or exists(select 1 from generate_series(1,jsonb_array_length(e->'answer')) i where position('[blank'||i||']' in e->>'template')=0
      or jsonb_typeof(e->'answer'->(i-1)) is distinct from 'array' or jsonb_array_length(e->'answer'->(i-1))=0)) limit 1;
  if v_bad is not null then raise exception 'Question %: the gaps and the answers do not match.',v_bad;end if;
  select q.ref into v_bad from jsonb_array_elements(p) e join student_sso_private.studio_questions q on q.school_id=p_school and q.ref=e->>'ref'
    where exists(select 1 from student_sso_private.studio_question_picks k where k.question_id=q.id)
      and (q.type,q.question,q.options,q.template,q.answer) is distinct from
        (e->>'type',e->>'question',nullif(e->'options','null'),e->>'template',nullif(e->'answer','null')) limit 1;
  if v_bad is not null then raise exception 'Question %: a student has this question already. Use a new ref for the changed question.',v_bad;end if;
  insert into student_sso_private.studio_questions as t(school_id,ref,family,class,subject,chapter,topic,subtopic,difficulty,type,title,
      question,options,template,answer,explanation)
    select p_school,e->>'ref',coalesce(e->>'family',e->>'ref'),e->>'class',e->>'subject',e->>'chapter',e->>'topic',e->>'subtopic',
      (e->>'difficulty')::smallint,e->>'type',e->>'title',e->>'question',nullif(e->'options','null'),e->>'template',nullif(e->'answer','null'),
      coalesce(e->>'explanation','')
    from jsonb_array_elements(p) e
  on conflict(school_id,ref) do update set family=excluded.family,class=excluded.class,subject=excluded.subject,chapter=excluded.chapter,
    topic=excluded.topic,subtopic=excluded.subtopic,difficulty=excluded.difficulty,type=excluded.type,title=excluded.title,
    question=excluded.question,options=excluded.options,template=excluded.template,answer=excluded.answer,explanation=excluded.explanation;
  get diagnostics n=row_count;
  return n;
end $$;

-- Makes a round with random codes. p_teacher is the staff user who sees it in studio_teacher_questions, or null.
create or replace function student_sso_private.create_question_round(p_school uuid,p_teacher uuid,p jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare r student_sso_private.studio_question_rounds;v_start integer;
begin
  v_start:=('x'||left(md5(gen_random_uuid()::text),7))::bit(28)::integer%1000000;
  insert into student_sso_private.studio_question_rounds(school_id,teacher_id,title,access_code,start_otp,submit_otp,minutes,set_size,class,section,subject,chapter)
    values(p_school,p_teacher,p->>'title',upper(left(md5(gen_random_uuid()::text),6)),lpad(v_start::text,6,'0'),
      lpad(((v_start+1+('x'||left(md5(gen_random_uuid()::text),7))::bit(28)::integer%999998)%1000000)::text,6,'0'),
      (p->>'minutes')::integer,(p->>'set_size')::integer,nullif(btrim(p->>'class'),''),nullif(btrim(p->>'section'),''),
      nullif(btrim(p->>'subject'),''),nullif(btrim(p->>'chapter'),'')) returning * into r;
  return to_jsonb(r)-'school_id'-'teacher_id';
end $$;

-- Frees all questions of a section, for example for a new school year. Old answers stay. Returns the number of sets.
create or replace function student_sso_private.release_studio_section(p_school uuid,p_class text,p_section text) returns integer
language plpgsql set search_path='' as $$
declare n integer;
begin
  update student_sso_private.studio_question_picks k set released_at=clock_timestamp() where k.released_at is null and k.school_id=p_school
    and k.class_key=student_sso_private.studio_name_key(p_class) and k.section_key=student_sso_private.studio_name_key(p_section);
  update student_sso_private.studio_question_sets s set released_at=clock_timestamp() where s.released_at is null and s.school_id=p_school
    and s.class_key=student_sso_private.studio_name_key(p_class) and s.section_key=student_sso_private.studio_name_key(p_section);
  get diagnostics n=row_count;
  return n;
end $$;

-- School staff only: a public.users row with a school, or Ledger access (the rule for class PINs in 009).
create or replace function public.studio_teacher_questions(p_action text,p jsonb default '{}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_school uuid;r student_sso_private.studio_question_rounds;s student_sso_private.studio_question_sets;
begin
  if auth.uid() is null then raise exception 'Sign in first.';end if;
  if to_regclass('public.users') is not null then
    execute 'select u.school_id from public.users u where u.id=$1' into v_school using auth.uid();
  end if;
  if v_school is null and public.has_ledger_access() then v_school:=public.ledger_school_id();end if;
  if v_school is null then raise exception 'This account is not linked to a school.' using errcode='42501';end if;
  if p_action='create' then
    if coalesce(btrim(p->>'title'),'')='' or coalesce(p->>'minutes','') !~ '^[0-9]{1,3}$' or (p->>'minutes')::integer not between 1 and 300
      or coalesce(p->>'set_size','5') !~ '^[0-9]{1,2}$' or coalesce((p->>'set_size')::integer,5) not between 1 and 20 then
      raise exception 'Enter a title, 1 to 300 minutes and 1 to 20 questions.';
    end if;
    return student_sso_private.create_question_round(v_school,auth.uid(),p);
  elsif p_action='list' then
    return coalesce((select jsonb_agg(to_jsonb(x)-'school_id'-'teacher_id'||jsonb_build_object(
        'sets',(select count(*) from student_sso_private.studio_question_sets k where k.round_id=x.id and (k.released_at is null or k.uploaded_at is not null)),
        'uploaded',(select count(*) from student_sso_private.studio_question_sets k where k.round_id=x.id and k.uploaded_at is not null)) order by x.created_at desc)
      from student_sso_private.studio_question_rounds x where x.school_id=v_school and x.teacher_id=auth.uid()),'[]');
  end if;
  if coalesce(p->>'id','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raise exception 'Round not found.';end if;
  select x.* into r from student_sso_private.studio_question_rounds x where x.id=(p->>'id')::uuid and x.school_id=v_school and x.teacher_id=auth.uid();
  if not found then raise exception 'Round not found.';end if;
  if p_action='close' then
    update student_sso_private.studio_question_rounds x set closed_at=coalesce(x.closed_at,clock_timestamp()) where x.id=r.id;
    return 'true';
  elsif p_action='release' then
    select x.* into s from student_sso_private.studio_question_sets x where x.round_id=r.id and x.student_id::text=p->>'student' and x.released_at is null for update;
    if not found then raise exception 'This student has no set in this round.';end if;
    if s.uploaded_at is not null then raise exception 'This set was uploaded, so its questions stay with the student.';end if;
    update student_sso_private.studio_question_picks k set released_at=clock_timestamp() where k.set_id=s.id;
    update student_sso_private.studio_question_sets x set released_at=clock_timestamp() where x.id=s.id;
    return 'true';
  elsif p_action='sets' then
    return coalesce((select jsonb_agg(jsonb_build_object('student',t.id,'name',t.name,'admission_number',t.admission_number,
        'questions',(select count(*) from student_sso_private.studio_question_picks k where k.set_id=x.id),'uploaded_at',x.uploaded_at) order by t.name,t.id)
      from student_sso_private.studio_question_sets x join public.students t on t.id=x.student_id
      where x.round_id=r.id and (x.released_at is null or x.uploaded_at is not null)),'[]');
  end if;
  raise exception 'Unknown teacher action.';
end $$;

create or replace function public.student_app_action(session_token text,app text,action text,payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set statement_timeout='30s' as $$
declare v_school uuid;v_student uuid;
begin
  select v.school_id,v.student_id into v_school,v_student from student_sso_private.rpc_live_session(session_token) v;
  if v_student is null then raise exception 'Student session is unavailable.' using errcode='42501';end if;
  if app='slidestudio' then return student_sso_private.slide_studio_student_action(v_school,v_student,action,payload);
  elsif app='htmlstudio' and action in ('question_list','question_take') then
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

do $$ declare f regprocedure;begin
  foreach f in array array['student_sso_private.studio_name_key(text)','student_sso_private.studio_answer_key(text)',
    'student_sso_private.studio_answer_right(student_sso_private.studio_questions,jsonb)','student_sso_private.studio_set_view(uuid)','student_sso_private.studio_has_family(uuid,text)',
    'student_sso_private.studio_free_questions(student_sso_private.studio_question_rounds,uuid,text,text)',
    'student_sso_private.studio_question_action(uuid,uuid,text,jsonb)','student_sso_private.import_studio_questions(uuid,jsonb)',
    'student_sso_private.create_question_round(uuid,uuid,jsonb)','student_sso_private.release_studio_section(uuid,text,text)',
    'public.studio_teacher_questions(text,jsonb)']::regprocedure[] loop
    execute format('revoke all on function %s from public,anon,authenticated,technikh_sso_runtime',f);
  end loop;
end $$;
grant execute on function student_sso_private.studio_question_action(uuid,uuid,text,jsonb) to technikh_sso_runtime;
grant execute on function public.studio_teacher_questions(text,jsonb) to authenticated;
-- create or replace keeps the 008 grants on student_app_action (anon only); restate them in case.
revoke all on function public.student_app_action(text,text,text,jsonb) from public,authenticated,technikh_sso_runtime;
grant execute on function public.student_app_action(text,text,text,jsonb) to anon;
do $$ begin
  if exists(select 1 from pg_roles where rolname='service_role') then
    revoke all on function public.student_app_action(text,text,text,jsonb),public.studio_teacher_questions(text,jsonb) from service_role;
  end if;
end $$;
notify pgrst,'reload schema';
