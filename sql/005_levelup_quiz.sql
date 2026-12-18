-- LevelUp quiz app (html_intranet_quiz) on the school's own Supabase, with students signed in through
-- this SSO backend. Follows 003/004: students reach quiz data only through
-- student_sso_private.levelup_student_action, called by technikh_sso_runtime; the student comes from the
-- session (school UUID + Ledger student UUID), never from the browser. Teachers stay on Supabase Auth
-- (RLS on auth.uid()) and keep the quiz repo's teacher and admin RPCs.
-- Tables come from the quiz repo's supabase_schema.sql + supabase_choice_quizzes.sql, WITHOUT its
-- students table/view, class_7_2026_27 or hostel roster parts: public.students is the Ledger's.
-- Additive and re-runnable: "if not exists" everywhere; no rows are deleted.

-- Teachers ---------------------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid references auth.users on delete cascade primary key,
  email text not null,
  full_name text,
  created_at timestamptz not null default timezone('utc', now())
);

-- Questions and quizzes ---------------------------------------------------------------------------
create table if not exists public.question_bank (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.profiles(id) on delete cascade,
  type text not null default 'MCQ',
  syllabus_tag text not null,
  question_text text not null,
  option_a text, option_b text, option_c text, option_d text,
  correct_option text not null,
  created_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  rounds integer not null default 1,
  question_count integer not null,
  duration_minutes integer not null,
  is_random boolean not null default false,
  randomize_questions boolean not null default false,
  randomize_options boolean not null default true,
  access_code varchar(10) unique not null,
  offline_mode boolean default false,
  start_otp text,
  submit_otp text,
  created_at timestamptz not null default timezone('utc', now())
);
alter table public.quizzes add column if not exists offline_mode boolean default false;
alter table public.quizzes add column if not exists start_otp text;
alter table public.quizzes add column if not exists submit_otp text;
alter table public.quizzes add column if not exists randomize_questions boolean not null default false;
alter table public.quizzes add column if not exists randomize_options boolean not null default true;
alter table public.quizzes add column if not exists choice_set_count integer check (choice_set_count in (2, 3));

create table if not exists public.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  question_bank_id uuid not null references public.question_bank(id) on delete cascade
);

-- Regular quiz results ----------------------------------------------------------------------------
create table if not exists public.student_results (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  student_name text not null,
  score integer not null,
  total_questions integer not null,
  response_snapshot jsonb not null default '[]'::jsonb,
  completed_at timestamptz not null default timezone('utc', now())
);
alter table public.student_results add column if not exists response_snapshot jsonb not null default '[]'::jsonb;
alter table public.student_results add column if not exists admission_number text;

create table if not exists public.student_responses (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  student_result_id uuid references public.student_results(id) on delete cascade,
  student_name text not null,
  question_text text not null,
  question_bank_id uuid references public.question_bank(id) on delete cascade,
  student_answer text not null,
  question_type text not null default 'MCQ',
  marks_assigned integer,
  ai_reasoning text,
  created_at timestamptz not null default timezone('utc', now())
);
alter table public.student_responses add column if not exists question_order integer;

-- Choice quizzes (2 or 3 papers) ------------------------------------------------------------------
create table if not exists public.choice_papers (
  quiz_id uuid primary key references public.quizzes on delete cascade,
  papers jsonb not null,
  start_otp text,
  submit_otp text,
  released_at timestamptz
);
create table if not exists public.choice_attempts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.choice_papers on delete cascade,
  admission text not null,
  student_name text not null,
  paper integer not null,
  deadline timestamptz,
  submitted_at timestamptz,
  unique (quiz_id, admission)
);
create table if not exists public.choice_answers (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references public.choice_attempts on delete cascade,
  question_id uuid not null,
  answer text not null,
  offline_mark integer not null check (offline_mark in (0, 1)),
  teacher_mark integer check (teacher_mark in (0, 1)),
  unique (attempt_id, question_id)
);
create table if not exists public.choice_votes (
  answer_id uuid references public.choice_answers on delete cascade,
  voter_admission text not null,
  vote integer not null check (vote in (-1, 1)),
  primary key (answer_id, voter_admission)
);
create table if not exists public.choice_teacher_votes (
  answer_id uuid primary key references public.choice_answers on delete cascade,
  vote integer not null check (vote in (-1, 1))
);

-- Who took it: the Ledger student, in this school. Named so later steps (rosters, assigned activities,
-- OMR imports) can join on them. One attempt per quiz and student.
alter table public.student_results add column if not exists school_id uuid;
alter table public.student_results add column if not exists student_id uuid references public.students(id) on delete cascade;
alter table public.student_responses add column if not exists school_id uuid;
alter table public.student_responses add column if not exists student_id uuid references public.students(id) on delete cascade;
alter table public.choice_attempts add column if not exists school_id uuid;
alter table public.choice_attempts add column if not exists student_id uuid references public.students(id) on delete cascade;
create unique index if not exists student_results_quiz_student_key on public.student_results(quiz_id, student_id);
create unique index if not exists choice_attempts_quiz_student_key on public.choice_attempts(quiz_id, student_id);
create index if not exists student_responses_result_idx on public.student_responses(student_result_id);

-- Server-side state of a regular quiz attempt (chosen questions + deadline). Private schema: no browser access.
create table if not exists student_sso_private.levelup_attempts (
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  school_id uuid not null,
  student_id uuid not null references public.students(id) on delete cascade,
  question_ids uuid[] not null,
  started_at timestamptz not null default clock_timestamp(),
  deadline timestamptz not null,
  primary key (quiz_id, student_id)
);
revoke all on student_sso_private.levelup_attempts from public, anon, authenticated, technikh_sso_runtime;

-- Row level security -------------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.question_bank enable row level security;
alter table public.quizzes enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.student_results enable row level security;
alter table public.student_responses enable row level security;
alter table public.choice_papers enable row level security;
alter table public.choice_attempts enable row level security;
alter table public.choice_answers enable row level security;
alter table public.choice_votes enable row level security;
alter table public.choice_teacher_votes enable row level security;

-- Teachers keep the quiz repo's table access; students have no Supabase session at all now.
grant select, insert, update, delete on public.profiles, public.question_bank, public.quizzes, public.quiz_questions to authenticated;
grant select, update, delete on public.student_results, public.student_responses to authenticated;
revoke insert on public.student_results, public.student_responses from public, anon, authenticated;
revoke all on public.profiles, public.question_bank, public.quizzes, public.quiz_questions,
  public.student_results, public.student_responses from anon;
revoke all on public.choice_papers, public.choice_attempts, public.choice_answers, public.choice_votes,
  public.choice_teacher_votes from public, anon, authenticated;

drop policy if exists "Teachers manage own profile" on public.profiles;
create policy "Teachers manage own profile" on public.profiles for all
  using (auth.uid() = id) with check (auth.uid() = id);

-- Questions, quizzes and their OTPs are read by their owner only. Students get questions (without
-- correct answers) from levelup_student_action; the quiz repo's public read policies are removed.
drop policy if exists "Public read access to question bank" on public.question_bank;
drop policy if exists "Teachers manage own question bank" on public.question_bank;
create policy "Teachers manage own question bank" on public.question_bank for all
  using (auth.uid() = teacher_id) with check (auth.uid() = teacher_id);

drop policy if exists "Anon can look up quizzes by access_code" on public.quizzes;
drop policy if exists "Teachers manage own quizzes" on public.quizzes;
create policy "Teachers manage own quizzes" on public.quizzes for all
  using (auth.uid() = teacher_id) with check (auth.uid() = teacher_id);

drop policy if exists "Public read access to quiz questions" on public.quiz_questions;
drop policy if exists "Teachers manage own quiz questions" on public.quiz_questions;
create policy "Teachers manage own quiz questions" on public.quiz_questions for all
  using (exists (select 1 from public.quizzes q where q.id = quiz_id and q.teacher_id = auth.uid()))
  with check (exists (select 1 from public.quizzes q where q.id = quiz_id and q.teacher_id = auth.uid()));

-- Results and responses: no browser inserts; a teacher reads, marks and deletes rows of quizzes they own.
drop policy if exists "Students can insert results" on public.student_results;
drop policy if exists "Public can select student_results" on public.student_results;
drop policy if exists "Authenticated users can manage student_results" on public.student_results;
drop policy if exists "Teachers can update student results for their quizzes" on public.student_results;
drop policy if exists "Teachers manage results of own quizzes" on public.student_results;
create policy "Teachers manage results of own quizzes" on public.student_results for all
  using (exists (select 1 from public.quizzes q where q.id = student_results.quiz_id and q.teacher_id = auth.uid()))
  with check (exists (select 1 from public.quizzes q where q.id = student_results.quiz_id and q.teacher_id = auth.uid()));

drop policy if exists "Students can insert responses" on public.student_responses;
drop policy if exists "Authenticated users can manage student responses" on public.student_responses;
drop policy if exists "Teachers manage responses of own quizzes" on public.student_responses;
create policy "Teachers manage responses of own quizzes" on public.student_responses for all
  using (exists (select 1 from public.quizzes q where q.id = student_responses.quiz_id and q.teacher_id = auth.uid()))
  with check (exists (select 1 from public.quizzes q where q.id = student_responses.quiz_id and q.teacher_id = auth.uid()));

-- The old browser student RPCs trusted admission + phone sent from the browser. 003 already revoked
-- choice_student_identity; revoke choice_student_action too where an earlier LevelUp install created it.
do $$ begin
  if to_regprocedure('public.choice_student_action(text,text,text,jsonb)') is not null then
    revoke all on function public.choice_student_action(text,text,text,jsonb) from public, anon, authenticated;
  end if;
  if to_regprocedure('public.choice_student_identity(text,text)') is not null then
    revoke all on function public.choice_student_identity(text,text) from public, anon, authenticated;
  end if;
end $$;

-- Choice quiz views and teacher RPCs: unchanged from the quiz repo. --------------------------------
create or replace view public.choice_answer_counts as
select a.*,
  count(*) filter (where v.vote = 1) + coalesce((t.vote = 1)::integer, 0) as ups,
  count(*) filter (where v.vote = -1) + coalesce((t.vote = -1)::integer, 0) as downs,
  count(*) filter (where v.vote = 1) as peer_ups,
  count(*) filter (where v.vote = -1) as peer_downs,
  t.vote as teacher_vote
from public.choice_answers a
left join public.choice_votes v on v.answer_id = a.id
left join public.choice_teacher_votes t on t.answer_id = a.id
group by a.id, t.vote;

create or replace view public.choice_grades as
select a.id, a.quiz_id, a.admission, a.student_name, a.paper, a.submitted_at, q.title,
  p.released_at,
  count(c.id)::integer as attempted,
  coalesce(max(c.offline_mark), 0) as offline_grade,
  max(case when c.peer_ups + c.peer_downs > 0 then (c.peer_ups > c.peer_downs)::integer end) as peer_grade,
  max(c.teacher_mark) as teacher_grade,
  coalesce(max(coalesce(c.teacher_mark, case when c.peer_ups + c.peer_downs > 0 then (c.peer_ups > c.peer_downs)::integer end, c.offline_mark)), 0) as grade,
  coalesce(sum(c.ups - c.downs), 0)::integer as bonus,
  coalesce(sum(c.ups), 0)::integer as likes,
  coalesce(sum(c.downs), 0)::integer as dislikes
from public.choice_attempts a join public.quizzes q on q.id = a.quiz_id
join public.choice_papers p on p.quiz_id = a.quiz_id
left join public.choice_answer_counts c on c.attempt_id = a.id
where a.submitted_at is not null
group by a.id, q.title, p.released_at;

revoke all on public.choice_answer_counts, public.choice_grades from public, anon, authenticated;

create or replace function public.save_choice_quiz(p_quiz uuid, p_settings jsonb, p_papers jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  paper jsonb;
  snapshot jsonb;
  papers jsonb := '[]';
  set_count integer := jsonb_array_length(p_papers);
begin
  if owner_id is null then raise exception 'Teacher sign-in required.'; end if;
  if set_count is null or set_count not in (2, 3) then raise exception 'Create two or three papers.'; end if;
  if (p_settings->>'duration_minutes')::integer not between 1 and 180 then
    raise exception 'Enter a duration between 1 and 180 minutes.';
  end if;
  for paper in select value from jsonb_array_elements(p_papers) loop
    if jsonb_array_length(paper) = 0 then raise exception 'Each paper needs at least one question.'; end if;
    select jsonb_agg(to_jsonb(q) - 'teacher_id' order by item.pos)
    into snapshot
    from jsonb_array_elements_text(paper) with ordinality item(id, pos)
    join public.question_bank q on q.id = item.id::uuid and q.teacher_id = owner_id
    where upper(btrim(q.type)) in ('MCQ','FIB','FILL IN THE BLANKS','SHORT ANSWER','CODE','CODE TYPE','HTML','CSS','JS','JAVASCRIPT','JAVA','CODESTUDIO','BLOCK CODING','BLOCK_CODING');
    if snapshot is null or jsonb_array_length(snapshot) <> jsonb_array_length(paper)
      or (select count(distinct value) from jsonb_array_elements_text(paper)) <> jsonb_array_length(paper) then
      raise exception 'Select distinct supported questions from your question bank for each paper.';
    end if;
    papers := papers || jsonb_build_array(snapshot);
  end loop;

  if p_quiz is null then
    insert into public.quizzes (teacher_id, title, access_code, duration_minutes, question_count,
      randomize_options, offline_mode, choice_set_count)
    values (owner_id, p_settings->>'title', p_settings->>'access_code', (p_settings->>'duration_minutes')::integer,
      (select max(jsonb_array_length(value)) from jsonb_array_elements(papers)),
      (p_settings->>'randomize_options')::boolean, (p_settings->>'offline_mode')::boolean,
      set_count) returning id into p_quiz;
  else
    perform 1 from public.quizzes where id = p_quiz and teacher_id = owner_id for update;
    if not found then raise exception 'Quiz not found.'; end if;
    if exists (select 1 from public.choice_attempts where quiz_id = p_quiz)
      or exists (select 1 from public.student_results where quiz_id = p_quiz)
      or exists (select 1 from public.choice_papers where quiz_id = p_quiz and released_at is not null) then
      raise exception 'This quiz has started. Create a new quiz to change its papers or settings.';
    end if;
    update public.quizzes set title = p_settings->>'title', access_code = p_settings->>'access_code',
      duration_minutes = (p_settings->>'duration_minutes')::integer,
      question_count = (select max(jsonb_array_length(value)) from jsonb_array_elements(papers)),
      rounds = 1, is_random = false, randomize_questions = false,
      randomize_options = (p_settings->>'randomize_options')::boolean,
      offline_mode = (p_settings->>'offline_mode')::boolean, start_otp = null,
      submit_otp = null, choice_set_count = set_count where id = p_quiz;
    delete from public.quiz_questions where quiz_id = p_quiz;
  end if;
  insert into public.choice_papers (quiz_id, papers, start_otp, submit_otp)
  values (p_quiz, papers, p_settings->>'start_otp', p_settings->>'submit_otp')
  on conflict (quiz_id) do update set papers = excluded.papers,
    start_otp = excluded.start_otp, submit_otp = excluded.submit_otp;
  return p_quiz;
end;
$$;

create or replace function public.choice_teacher_action(p_quiz uuid, p_action text, p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  config public.choice_papers;
  reaction integer;
begin
  perform 1 from public.quizzes where id = p_quiz and teacher_id = auth.uid() for update;
  if not found then raise exception 'Quiz not found.'; end if;
  select * into config from public.choice_papers where quiz_id = p_quiz;
  if not found then raise exception 'Choice quiz not found.'; end if;

  case p_action
    when 'papers' then return jsonb_build_object('start_otp', config.start_otp, 'submit_otp', config.submit_otp,
      'papers', (select jsonb_agg(
      (select jsonb_agg(question->>'id' order by pos)
       from jsonb_array_elements(paper.value) with ordinality as q(question, pos)) order by paper.pos)
      from jsonb_array_elements(config.papers) with ordinality paper(value, pos)));
    when 'release' then
      if exists (select 1 from public.choice_attempts where quiz_id = p_quiz
        and submitted_at is null and clock_timestamp() <= deadline + interval '90 seconds') then
        raise exception 'An attempt is still within its submission window.';
      end if;
      update public.choice_papers set released_at = coalesce(released_at, clock_timestamp()) where quiz_id = p_quiz;
    when 'close' then
      update public.choice_papers set released_at = clock_timestamp()
      where quiz_id = p_quiz and released_at is null;
    when 'open' then
      if config.released_at is not null then
        update public.choice_papers set released_at = null where quiz_id = p_quiz;
        update public.choice_attempts set deadline = null
        where quiz_id = p_quiz and submitted_at is null;
      end if;
    when 'vote' then
      reaction := (p_payload->>'vote')::integer;
      if reaction is null or reaction not in (-1, 1) then raise exception 'Invalid vote.'; end if;
      insert into public.choice_teacher_votes (answer_id, vote)
      select c.id, reaction from public.choice_answers c
      join public.choice_attempts a on a.id = c.attempt_id
      where a.quiz_id = p_quiz and a.submitted_at is not null and c.id = (p_payload->>'answer_id')::uuid
      on conflict (answer_id) do update set vote = excluded.vote;
      if not found then raise exception 'Answer not found.'; end if;
    when 'mark' then
      update public.choice_answers c set teacher_mark = (p_payload->>'mark')::integer
      from public.choice_attempts a where c.attempt_id = a.id and a.quiz_id = p_quiz
        and a.submitted_at is not null and c.id = (p_payload->>'answer_id')::uuid;
      if not found then raise exception 'Answer not found.'; end if;
    when 'load' then null;
    else raise exception 'Unknown teacher action.';
  end case;

  select * into config from public.choice_papers where quiz_id = p_quiz;
  return jsonb_build_object(
    'released_at', config.released_at,
    'start_otp', config.start_otp, 'submit_otp', config.submit_otp,
    'attempts', coalesce((select jsonb_agg((to_jsonb(g) - 'admission') || jsonb_build_object('answers', coalesce((
      select jsonb_agg(to_jsonb(c) || jsonb_build_object('question', item.value->>'question_text',
        'solution', item.value->>'correct_option') order by item.pos)
      from public.choice_answer_counts c
      cross join lateral jsonb_array_elements(config.papers->g.paper) with ordinality item(value, pos)
      where c.attempt_id = g.id and c.question_id::text = item.value->>'id'), '[]'::jsonb)) order by g.submitted_at desc)
      from public.choice_grades g where g.quiz_id = p_quiz), '[]'::jsonb));
end;
$$;

revoke all on function public.choice_teacher_action(uuid, text, jsonb), public.save_choice_quiz(uuid, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.choice_teacher_action(uuid, text, jsonb), public.save_choice_quiz(uuid, jsonb, jsonb)
  to authenticated;

-- Admin RPCs: unchanged from the quiz repo's supabase_admin_access.sql. ----------------------------
create or replace function public.admin_quiz_records(
  quiz_id_filter uuid default null, result_id_filter uuid default null, page_offset integer default 0
) returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from auth.users u where u.id = auth.uid()
      and u.raw_app_meta_data -> 'quiz_admin' = 'true'::jsonb) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if result_id_filter is not null then
    return query
      select jsonb_build_object(
        'student_name', r.student_name, 'score', r.score, 'total_questions', r.total_questions,
        'responses', case
          when jsonb_typeof(to_jsonb(r) -> 'response_snapshot') = 'array' and to_jsonb(r) -> 'response_snapshot' <> '[]'::jsonb
          then to_jsonb(r) -> 'response_snapshot'
          else coalesce((select jsonb_agg(jsonb_build_object(
                'question_text', s.question_text, 'student_answer', s.student_answer,
                'marks_assigned', s.marks_assigned, 'question_order', to_jsonb(s) -> 'question_order'
              ) order by to_jsonb(s) -> 'question_order', s.created_at, s.id)
            from public.student_responses s where s.student_result_id = r.id and s.quiz_id = r.quiz_id), '[]'::jsonb)
        end)
      from public.student_results r where r.id = result_id_filter and r.quiz_id = quiz_id_filter;
  elsif quiz_id_filter is not null then
    return query
      select jsonb_build_object('id', r.id, 'student_name', r.student_name, 'score', r.score,
        'total_questions', r.total_questions, 'completed_at', r.completed_at)
      from public.student_results r where r.quiz_id = quiz_id_filter
      order by r.completed_at desc, r.id desc offset greatest(page_offset, 0) limit 51;
  else
    return query
      select jsonb_build_object('id', q.id, 'title', q.title, 'access_code', q.access_code,
        'question_count', q.question_count, 'teacher', coalesce(nullif(p.full_name, ''), p.email, 'Unknown teacher'))
      from public.quizzes q left join public.profiles p on p.id = q.teacher_id
      order by q.created_at desc, q.id desc offset greatest(page_offset, 0) limit 51;
  end if;
end;
$$;
revoke all on function public.admin_quiz_records(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_quiz_records(uuid, uuid, integer) to authenticated;

create or replace function public.admin_teacher_records(teacher_id_filter uuid default null, page_offset integer default 0)
returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from auth.users u where u.id = auth.uid()
      and u.raw_app_meta_data -> 'quiz_admin' = 'true'::jsonb) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if teacher_id_filter is null then
    return query
      select jsonb_build_object('id', p.id, 'name', coalesce(nullif(p.full_name, ''), p.email), 'email', p.email,
        'quiz_count', (select count(*) from public.quizzes q where q.teacher_id = p.id))
      from public.profiles p order by lower(coalesce(nullif(p.full_name, ''), p.email)), p.id
      offset greatest(page_offset, 0) limit 51;
  else
    return query
      select jsonb_build_object('id', q.id, 'title', q.title, 'access_code', q.access_code, 'question_count', q.question_count)
      from public.quizzes q where q.teacher_id = teacher_id_filter
      order by q.created_at desc, q.id desc offset greatest(page_offset, 0) limit 51;
  end if;
end;
$$;
revoke all on function public.admin_teacher_records(uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_teacher_records(uuid, integer) to authenticated;

-- Regular-quiz scoring, ported from js/quiz.js (resolveQuestionType + normalizeAnswerString + isAnswerCorrect).
-- HTML, EXCEL and Block Coding answers score 0 here and wait for teacher marks, as in the browser before.
create or replace function student_sso_private.levelup_question_type(p_question jsonb)
returns text language sql immutable set search_path = '' as $$
  select case
    when raw in ('BLOCK CODING', 'BLOCK_CODING') then 'Block Coding'
    when raw in ('SHORT ANSWER', 'SHORT_ANSWER', 'SHORTANSWER', 'SA') and body ~ '\ycopy\s+recipe\s+to\s+answer\y' then 'Block Coding'
    when raw = 'MCQ' then 'MCQ'
    when raw in ('FIB', 'FILL IN THE BLANKS') then 'FIB'
    when raw in ('CODE', 'CODE TYPE', 'CSS', 'JAVASCRIPT', 'JS', 'JAVA') then 'CODE'
    when raw like '%HTML%' or raw like '%CODESTUDIO%' then 'HTML'
    when raw = 'EXCEL' or raw like '%EXCEL%' or raw like '%SPREADSHEET%' or raw = 'TABLE' then 'EXCEL'
    when body ~ '\y(write|create|build|code|design)\s+(an?\s+)?html\y' or body ~ '\yhtml\s+code\y' then 'HTML'
    when body ~ '\y(create|prepare|make)\s+(an?\s+)?(excel|spreadsheet|table\s+report)\y'
      and body !~ '\y(which|what|choose)\y' then 'EXCEL'
    else 'Short Answer'
  end
  from (select upper(regexp_replace(coalesce(p_question->>'type', ''), '^\s+|\s+$', '', 'g')) as raw,
               lower(coalesce(p_question->>'question_text', '')) as body) t;
$$;

create or replace function student_sso_private.levelup_normalize(p_text text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(
    regexp_replace(lower(regexp_replace(coalesce(p_text, ''), '^\s+|\s+$', '', 'g')), '[.,/#!$%^&*;:{}=\-_`~()?"'']', '', 'g'),
    '\s+', ' ', 'g');
$$;

create or replace function student_sso_private.levelup_is_correct(p_question jsonb, p_answer text)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  answer text := regexp_replace(coalesce(p_answer, ''), '^\s+|\s+$', '', 'g');
  expected text := regexp_replace(coalesce(p_question->>'correct_option', ''), '^\s+|\s+$', '', 'g');
  kind text := student_sso_private.levelup_question_type(p_question);
begin
  if answer = '' then return false; end if;
  if kind = 'MCQ' then return expected <> '' and upper(left(answer, 1)) = upper(left(expected, 1)); end if;
  if kind in ('HTML', 'EXCEL', 'Block Coding') then return false; end if;
  if expected = '' then return false; end if;
  return student_sso_private.levelup_normalize(answer) <> ''
    and student_sso_private.levelup_normalize(answer) = student_sso_private.levelup_normalize(expected);
end;
$$;

-- The student action -------------------------------------------------------------------------------
-- Actions: profile, open, start, submit, history, review, vote. Student identity and name come from
-- public.students via the session; the payload only carries quiz ids, access codes, OTPs and answers.
-- Errors raised with plain "raise exception" (SQLSTATE P0001) carry a message for the student.
create or replace function student_sso_private.levelup_student_action(
  p_school uuid, p_student uuid, p_action text, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  st public.students;
  admission_key text;
  q public.quizzes;
  config public.choice_papers;
  a public.choice_attempts;
  la student_sso_private.levelup_attempts;
  r public.student_results;
  paper_questions jsonb;
  question jsonb;
  answer_text text;
  expected text;
  offline_mark integer;
  vote_value integer;
  destination uuid;
  pool_size integer;
  pick integer;
  score integer := 0;
  snapshot jsonb := '[]'::jsonb;
  marks jsonb := '[]'::jsonb;
  pos integer := 0;
  correct boolean;
begin
  perform student_sso_private.require_active_student(p_school, p_student);
  select * into st from public.students s where s.school_id = p_school and s.id = p_student;
  admission_key := lower(btrim(st.admission_number));
  p_payload := coalesce(p_payload, '{}'::jsonb);

  if p_action = 'profile' then
    return jsonb_build_object('name', st.name, 'admission_number', st.admission_number,
      'class', to_jsonb(st)->>'class', 'section', to_jsonb(st)->>'section');
  end if;

  if p_action = 'history' then
    return jsonb_build_object(
      'choice', coalesce((select jsonb_agg(to_jsonb(g) - 'admission' - 'student_name' order by g.submitted_at desc)
        from public.choice_grades g join public.choice_attempts ca on ca.id = g.id
        where ca.student_id = p_student), '[]'::jsonb),
      'regular', coalesce((select jsonb_agg(jsonb_build_object('title', z.title, 'score', x.score,
          'total_questions', x.total_questions, 'submitted_at', x.completed_at, 'result_id', x.id,
          'access_code', z.access_code) order by x.completed_at desc)
        from public.student_results x join public.quizzes z on z.id = x.quiz_id
        where x.student_id = p_student), '[]'::jsonb));
  end if;

  if p_action not in ('open', 'start', 'submit', 'review', 'vote') or p_action is null then
    raise exception 'Unknown quiz action.';
  end if;

  -- Find the quiz by access code or id.
  if p_payload ? 'access_code' then
    select * into q from public.quizzes z where upper(z.access_code) = upper(btrim(p_payload->>'access_code'));
  else
    begin
      select * into q from public.quizzes z where z.id = (p_payload->>'quiz_id')::uuid;
    exception when invalid_text_representation then q := null;
    end;
  end if;
  if q.id is null then raise exception 'No quiz matches that access code. Check it with your teacher.'; end if;

  if p_action = 'open' then
    select * into config from public.choice_papers where quiz_id = q.id;
    return jsonb_build_object('quiz_id', q.id, 'title', q.title, 'access_code', q.access_code,
      'mode', case when q.choice_set_count is not null and config.quiz_id is not null then 'choice' else 'regular' end,
      'choice_set_count', q.choice_set_count, 'duration_minutes', q.duration_minutes,
      'question_count', q.question_count, 'rounds', greatest(coalesce(q.rounds, 1), 1), 'randomize_options', q.randomize_options,
      'randomize_questions', coalesce(q.randomize_questions or q.is_random, false),
      'needs_start_otp', coalesce(q.offline_mode, false), 'needs_submit_otp', coalesce(q.offline_mode, false),
      'submitted', case when q.choice_set_count is not null
        then exists (select 1 from public.choice_attempts x where x.quiz_id = q.id and x.student_id = p_student and x.submitted_at is not null)
        else exists (select 1 from public.student_results x where x.quiz_id = q.id and x.student_id = p_student) end);
  end if;

  -- Regular quizzes -------------------------------------------------------------------------------
  if q.choice_set_count is null then
    if p_action in ('review', 'vote') then raise exception 'Peer review is only for choice quizzes.'; end if;
    select * into r from public.student_results x where x.quiz_id = q.id and x.student_id = p_student;
    if found then
      return jsonb_build_object('submitted', true, 'result_id', r.id, 'score', r.score, 'total_questions', r.total_questions);
    end if;
    select * into la from student_sso_private.levelup_attempts x where x.quiz_id = q.id and x.student_id = p_student for update;

    if p_action = 'start' then
      if q.offline_mode and q.start_otp is distinct from (p_payload->>'otp') then raise exception 'Invalid Start OTP.'; end if;
      if la.quiz_id is null then
        select count(*) into pool_size from public.quiz_questions qq where qq.quiz_id = q.id;
        if pool_size = 0 then raise exception 'This quiz has no questions yet. Tell your teacher.'; end if;
        pick := case when q.question_count >= 1 then least(q.question_count, pool_size) else pool_size end;
        insert into student_sso_private.levelup_attempts(quiz_id, school_id, student_id, question_ids, deadline)
        select q.id, p_school, p_student, array_agg(id), clock_timestamp() + make_interval(mins => q.duration_minutes)
        from (select qq.question_bank_id as id from public.quiz_questions qq where qq.quiz_id = q.id
              order by case when pick < pool_size or q.randomize_questions or q.is_random then random() end, qq.id
              limit pick) chosen
        on conflict (quiz_id, student_id) do nothing;
        select * into la from student_sso_private.levelup_attempts x where x.quiz_id = q.id and x.student_id = p_student;
      end if;
      if clock_timestamp() >= la.deadline + interval '90 seconds' then return jsonb_build_object('expired', true); end if;
      return jsonb_build_object('mode', 'regular', 'quiz_id', q.id, 'deadline', la.deadline, 'server_now', clock_timestamp(),
        'questions', (select jsonb_agg(to_jsonb(b) - 'correct_option' - 'teacher_id' order by k.ord)
          from unnest(la.question_ids) with ordinality k(id, ord) join public.question_bank b on b.id = k.id));
    end if;

    -- submit
    if la.quiz_id is null then raise exception 'Start the quiz first.'; end if;
    if clock_timestamp() >= la.deadline + interval '90 seconds' then raise exception 'The submission window has ended.'; end if;
    if q.offline_mode and q.submit_otp is distinct from (p_payload->>'otp') then raise exception 'Invalid Submit OTP.'; end if;
    if jsonb_typeof(p_payload->'answers') is distinct from 'object' then raise exception 'Send your answers.'; end if;
    for question in select to_jsonb(b) from unnest(la.question_ids) with ordinality k(id, ord)
        join public.question_bank b on b.id = k.id order by k.ord loop
      pos := pos + 1;
      answer_text := coalesce(p_payload->'answers'->>(question->>'id'), '');
      if length(answer_text) > 250000 then raise exception 'An answer exceeds the size limit.'; end if;
      correct := student_sso_private.levelup_is_correct(question, answer_text);
      score := score + correct::integer;
      marks := marks || jsonb_build_object('id', question->>'id', 'correct_option', question->>'correct_option', 'is_correct', correct);
      snapshot := snapshot || jsonb_build_object('quiz_id', q.id, 'question_bank_id', question->>'id',
        'question_text', question->>'question_text', 'student_answer', answer_text,
        'attachments', case when jsonb_typeof(p_payload->'attachments'->(question->>'id')) = 'array'
          then p_payload->'attachments'->(question->>'id') else '[]'::jsonb end,
        'question_type', case when student_sso_private.levelup_question_type(question) = 'CODE' then 'CODE'
          else coalesce(question->>'type', 'MCQ') end,
        'question_order', pos);
    end loop;
    if octet_length(snapshot::text) > 20971520 then raise exception 'Your answers are too large to submit.'; end if;
    insert into public.student_results(quiz_id, student_name, admission_number, score, total_questions,
        response_snapshot, school_id, student_id)
      values (q.id, st.name, st.admission_number, score, pos, snapshot, p_school, p_student)
      on conflict (quiz_id, student_id) do nothing returning * into r;
    if r.id is null then
      select * into r from public.student_results x where x.quiz_id = q.id and x.student_id = p_student;
      return jsonb_build_object('submitted', true, 'result_id', r.id, 'score', r.score, 'total_questions', r.total_questions);
    end if;
    insert into public.student_responses(quiz_id, student_result_id, student_name, question_text, question_bank_id,
        student_answer, question_type, marks_assigned, question_order, school_id, student_id)
      select q.id, r.id, st.name, item->>'question_text', (item->>'question_bank_id')::uuid, item->>'student_answer',
        item->>'question_type', null, (item->>'question_order')::integer, p_school, p_student
      from jsonb_array_elements(snapshot) item;
    delete from student_sso_private.levelup_attempts x where x.quiz_id = q.id and x.student_id = p_student;
    return jsonb_build_object('submitted', true, 'result_id', r.id, 'score', r.score,
      'total_questions', r.total_questions, 'marks', marks, 'first_submit', true);
  end if;

  -- Choice quizzes: choice_student_action's logic, keyed by the session's student. ----------------
  select * into config from public.choice_papers where quiz_id = q.id;
  if not found then raise exception 'Choice quiz not found.'; end if;
  select * into a from public.choice_attempts x where x.quiz_id = q.id and x.student_id = p_student for update;

  if p_action = 'start' then
    if a.submitted_at is not null then return jsonb_build_object('submitted', true); end if;
    if config.released_at is not null then return jsonb_build_object('closed', true, 'review_available', true); end if;
    if q.offline_mode and config.start_otp is distinct from (p_payload->>'otp') then raise exception 'Invalid Start OTP.'; end if;
    if a.id is null then
      insert into public.choice_attempts (quiz_id, admission, student_name, paper, deadline, school_id, student_id)
      values (q.id, admission_key, st.name, floor(random() * q.choice_set_count)::integer,
        clock_timestamp() + make_interval(mins => q.duration_minutes), p_school, p_student)
      on conflict do nothing;
      select * into a from public.choice_attempts x where x.quiz_id = q.id and x.student_id = p_student for update;
      if a.id is null then raise exception 'Another attempt already uses this admission number.'; end if;
    end if;
    if a.submitted_at is not null then return jsonb_build_object('submitted', true); end if;
    if a.deadline is null then
      update public.choice_attempts set deadline = clock_timestamp() + make_interval(mins => q.duration_minutes)
      where id = a.id returning * into a;
    end if;
    if clock_timestamp() >= a.deadline + interval '90 seconds' then return jsonb_build_object('expired', true); end if;
    return jsonb_build_object('mode', 'choice', 'quiz_id', q.id, 'paper', a.paper + 1, 'deadline', a.deadline,
      'server_now', clock_timestamp(), 'questions',
      (select jsonb_agg(value - 'correct_option' order by n)
        from jsonb_array_elements(config.papers->a.paper) with ordinality as questions(value, n)));
  end if;

  if a.id is null and p_action = 'submit' then raise exception 'Start the quiz first.'; end if;
  paper_questions := config.papers->a.paper;

  if p_action = 'submit' then
    if a.submitted_at is not null then return jsonb_build_object('submitted', true); end if;
    if config.released_at is not null then raise exception 'This quiz is closed.'; end if;
    if a.deadline is null then raise exception 'Rejoin the quiz from the lobby to start your timer.'; end if;
    if q.offline_mode and config.submit_otp is distinct from (p_payload->>'otp') then raise exception 'Invalid Submit OTP.'; end if;
    if clock_timestamp() >= a.deadline + interval '90 seconds' then raise exception 'The submission window has ended.'; end if;
    for question in select value from jsonb_array_elements(paper_questions) loop
      answer_text := p_payload->'answers'->>(question->>'id');
      if coalesce(answer_text, '') !~ '[^[:space:]]' then continue; end if;
      if length(answer_text) > 250000 then raise exception 'An answer exceeds the size limit.'; end if;
      expected := question->>'correct_option';
      offline_mark := case
        when upper(question->>'type') = 'MCQ' then (upper(btrim(answer_text)) = upper(btrim(expected)))::integer
        when upper(question->>'type') in ('FIB','FILL IN THE BLANKS','SHORT ANSWER') then
          (lower(regexp_replace(btrim(answer_text), '[[:space:]]+', ' ', 'g')) =
           lower(regexp_replace(btrim(expected), '[[:space:]]+', ' ', 'g')))::integer
        else (regexp_replace(answer_text, '^[[:space:]]+|[[:space:]]+$', '', 'g') =
              regexp_replace(expected, '^[[:space:]]+|[[:space:]]+$', '', 'g'))::integer
      end;
      insert into public.choice_answers (attempt_id, question_id, answer, offline_mark)
      values (a.id, (question->>'id')::uuid, answer_text, offline_mark);
    end loop;
    update public.choice_attempts set submitted_at = clock_timestamp() where id = a.id;
    return jsonb_build_object('submitted', true, 'first_submit', true);
  end if;

  if p_action = 'vote' then
    if a.submitted_at is null and config.released_at is null then raise exception 'Peer review has not opened.'; end if;
    begin
      destination := (p_payload->>'answer_id')::uuid;
      vote_value := (p_payload->>'vote')::integer;
    exception when invalid_text_representation then raise exception 'Invalid vote.';
    end;
    if vote_value is null or vote_value not in (-1, 1) then raise exception 'Invalid vote.'; end if;
    if not exists (select 1 from public.choice_answers c join public.choice_attempts other on other.id = c.attempt_id
      where c.id = destination and other.quiz_id = q.id and other.student_id is distinct from p_student
        and other.submitted_at is not null) then
      raise exception 'That answer cannot be reviewed.';
    end if;
    insert into public.choice_votes (answer_id, voter_admission, vote) values (destination, admission_key, vote_value)
    on conflict (answer_id, voter_admission) do update set vote = excluded.vote;
    return (select jsonb_build_object('ups', c.ups, 'downs', c.downs) from public.choice_answer_counts c where c.id = destination);
  end if;

  -- review
  if a.submitted_at is null and config.released_at is null then
    raise exception 'Submit your paper or wait for the teacher to close the quiz to join peer review.';
  end if;
  return jsonb_build_object(
    'quiz_id', q.id, 'title', q.title, 'released_at', config.released_at,
    'grade', (select to_jsonb(g) - 'admission' - 'student_name' from public.choice_grades g where g.id = a.id),
    'own', coalesce((select jsonb_agg(jsonb_build_object('question', item.value->>'question_text',
      'solution', item.value->>'correct_option', 'answer', c.answer, 'offline_mark', c.offline_mark,
      'teacher_mark', c.teacher_mark,
      'options', case when item.value->>'type' = 'MCQ' then jsonb_build_array(
        item.value->>'option_a', item.value->>'option_b', item.value->>'option_c', item.value->>'option_d') end)
      order by item.pos)
      from jsonb_array_elements(case when a.submitted_at is not null then paper_questions end) with ordinality item(value, pos)
      left join public.choice_answers c on c.attempt_id = a.id and c.question_id = (item.value->>'id')::uuid), '[]'::jsonb),
    'peers', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'answer', c.answer, 'question', item->>'question_text',
        'solution', item->>'correct_option',
        'options', case when item->>'type' = 'MCQ' then jsonb_build_array(
          item->>'option_a', item->>'option_b', item->>'option_c', item->>'option_d') end,
        'vote', v.vote, 'ups', c.ups, 'downs', c.downs) order by c.id)
      from public.choice_answer_counts c join public.choice_attempts other on other.id = c.attempt_id
      cross join lateral jsonb_array_elements(config.papers->other.paper) item
      left join public.choice_votes v on v.answer_id = c.id and v.voter_admission = admission_key
      where other.quiz_id = q.id and other.id is distinct from a.id and other.submitted_at is not null
        and item->>'id' = c.question_id::text), '[]'::jsonb)
  );
end;
$$;

revoke all on function student_sso_private.levelup_question_type(jsonb), student_sso_private.levelup_normalize(text),
  student_sso_private.levelup_is_correct(jsonb, text),
  student_sso_private.levelup_student_action(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function student_sso_private.levelup_student_action(uuid, uuid, text, jsonb) to technikh_sso_runtime;

notify pgrst, 'reload schema';
