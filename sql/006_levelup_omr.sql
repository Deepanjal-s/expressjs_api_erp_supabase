-- Apply after Ledger 14 and LevelUp 005. The migration runner supplies the transaction.
-- Paper quizzes use the same LevelUp result tables as online quizzes.
create table if not exists public.quiz_section_assignments (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  school_id uuid not null references public.schools(id),
  academic_year text not null,
  class text not null,
  section text not null,
  created_by uuid not null references auth.users(id),
  unique (quiz_id, school_id, academic_year, class, section)
);

create table if not exists public.quiz_omr_layouts (
  quiz_id uuid primary key references public.quizzes(id) on delete cascade,
  school_id uuid not null references public.schools(id),
  created_by uuid not null references auth.users(id),
  template_name text not null,
  roll_field text not null default 'Roll_no',
  roll_digits integer not null check (roll_digits between 1 and 64),
  booklet_field text,
  question_fields jsonb not null,
  answer_key jsonb not null,
  attempt_sections jsonb not null default '[]'::jsonb,
  points_correct integer not null default 3 check (points_correct between 1 and 100),
  points_wrong integer not null default -1 check (points_wrong between -100 and 0),
  points_skipped integer not null default 0 check (points_skipped between -100 and 0),
  updated_at timestamptz not null default now()
);

alter table public.quiz_section_assignments enable row level security;
alter table public.quiz_omr_layouts enable row level security;
revoke all on public.quiz_section_assignments, public.quiz_omr_layouts from public, anon, authenticated;
grant select on public.quiz_section_assignments, public.quiz_omr_layouts to authenticated;
drop policy if exists omr_assignments_teacher_read on public.quiz_section_assignments;
create policy omr_assignments_teacher_read on public.quiz_section_assignments for select to authenticated
  using (created_by = auth.uid() and exists
    (select 1 from public.quizzes q where q.id = quiz_id and q.teacher_id = auth.uid()));
drop policy if exists omr_layouts_teacher_read on public.quiz_omr_layouts;
create policy omr_layouts_teacher_read on public.quiz_omr_layouts for select to authenticated
  using (created_by = auth.uid() and exists
    (select 1 from public.quizzes q where q.id = quiz_id and q.teacher_id = auth.uid()));

create table if not exists public.omr_import_batches (
  id uuid primary key,
  user_id uuid not null references auth.users(id),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  payload jsonb not null,
  imported integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.omr_import_batches add column if not exists school_id uuid references public.schools(id);
alter table public.omr_import_batches add column if not exists assignment_id uuid;
alter table public.omr_import_batches add column if not exists academic_year text;
alter table public.omr_import_batches add column if not exists class text;
alter table public.omr_import_batches add column if not exists section text;
alter table public.omr_import_batches add column if not exists extra_answers integer not null default 0;
alter table public.omr_import_batches enable row level security;
revoke all on public.omr_import_batches from public, anon, authenticated;

-- Replace the legacy principal import permission with teacher ownership.
drop policy if exists "OMR staff quiz read" on public.quizzes;
drop policy if exists "OMR staff link read" on public.quiz_questions;
drop policy if exists "OMR staff bank read" on public.question_bank;
do $$
begin
  if to_regprocedure('public.import_omr_batch(uuid,uuid,jsonb)') is not null then
    revoke execute on function public.import_omr_batch(uuid,uuid,jsonb) from public, anon, authenticated;
  end if;
end $$;

alter table public.student_results add column if not exists source text not null default 'online'
  check (source in ('online', 'omr'));
alter table public.student_results add column if not exists max_score integer check (max_score >= 0);
alter table public.student_results add column if not exists omr_batch_id uuid
  references public.omr_import_batches(id) on delete set null;

-- The online manual-grading flow does not own a score produced by OMR.
drop policy if exists omr_results_server_scored on public.student_results;
create policy omr_results_server_scored on public.student_results as restrictive for update to authenticated
  using (source <> 'omr') with check (source <> 'omr' and omr_batch_id is null);
drop policy if exists omr_responses_server_scored on public.student_responses;
create policy omr_responses_server_scored on public.student_responses as restrictive for update to authenticated
  using (not exists (select 1 from public.student_results r where r.id = student_result_id and r.source = 'omr'))
  with check (not exists (select 1 from public.student_results r where r.id = student_result_id and r.source = 'omr'));

create or replace function student_sso_private.omr_teacher_school(p_quiz uuid)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare
  school uuid;
begin
  if auth.uid() is null or not exists
    (select 1 from public.quizzes q where q.id = p_quiz and q.teacher_id = auth.uid()) then
    raise exception 'Only the owner of the quiz can manage its paper results.';
  end if;
  select u.school_id into school from public.users u where u.id = auth.uid();
  -- Existing LevelUp teachers may have only an Auth profile in a dedicated school project.
  if school is null and (select count(*) from public.schools) = 1 then
    select s.id into school from public.schools s;
  end if;
  if school is null then raise exception 'The teacher account needs a school assignment.'; end if;
  return school;
end $$;

create or replace function public.omr_quiz_sections(p_quiz uuid)
returns table(academic_year text, class text, section text, student_count integer)
language sql stable security definer set search_path = '' as $$
  select e.academic_year, e.class, e.section, count(*)::int
    from public.student_section_enrollments e
    join public.students s on s.id = e.student_id and s.school_id = e.school_id and s.status = 'active'
    where e.school_id = student_sso_private.omr_teacher_school(p_quiz) and e.status = 'active'
    group by e.academic_year, e.class, e.section
    order by e.academic_year desc, e.class, e.section;
$$;

create or replace function public.assign_omr_quiz(p_quiz uuid, p_year text, p_class text, p_section text)
returns public.quiz_section_assignments language plpgsql security definer set search_path = '' as $$
declare
  school uuid := student_sso_private.omr_teacher_school(p_quiz);
  assignment public.quiz_section_assignments;
begin
  if not exists (select 1 from public.omr_quiz_sections(p_quiz) s
    where (s.academic_year, s.class, s.section) = (p_year, p_class, p_section)) then
    raise exception 'Choose a class section with active Ledger enrollments.';
  end if;
  insert into public.quiz_section_assignments (quiz_id, school_id, academic_year, class, section, created_by)
    values (p_quiz, school, p_year, p_class, p_section, auth.uid())
    on conflict (quiz_id, school_id, academic_year, class, section) do nothing
    returning * into assignment;
  if not found then
    select * into strict assignment from public.quiz_section_assignments a where
      (a.quiz_id, a.school_id, a.academic_year, a.class, a.section, a.created_by) =
      (p_quiz, school, p_year, p_class, p_section, auth.uid());
  end if;
  return assignment;
end $$;

create or replace function student_sso_private.omr_require_assignment(p_quiz uuid, p_assignment uuid)
returns public.quiz_section_assignments language plpgsql stable security definer set search_path = '' as $$
declare
  school uuid := student_sso_private.omr_teacher_school(p_quiz);
  chosen public.quiz_section_assignments;
begin
  select * into chosen from public.quiz_section_assignments a where
    (a.id, a.quiz_id, a.school_id, a.created_by) = (p_assignment, p_quiz, school, auth.uid());
  if not found then raise exception 'This quiz is not assigned to the selected class section.'; end if;
  return chosen;
end $$;

create or replace function public.omr_section_roster(p_quiz uuid, p_assignment uuid)
returns table(roll_number text, student_name text) language sql stable security definer set search_path = '' as $$
  select e.roll_number, s.name
    from student_sso_private.omr_require_assignment(p_quiz, p_assignment) a
    join public.student_section_enrollments e on
      (e.school_id, e.academic_year, e.class, e.section) = (a.school_id, a.academic_year, a.class, a.section)
    join public.students s on s.id = e.student_id and s.school_id = e.school_id
    where e.status = 'active' and s.status = 'active'
    order by e.roll_number;
$$;

create or replace function student_sso_private.omr_fixed_questions(p_quiz uuid)
returns uuid[] language plpgsql stable security definer set search_path = '' as $$
declare
  quiz public.quizzes;
  ids uuid[];
begin
  select * into quiz from public.quizzes where id = p_quiz;
  select array_agg(b.id order by b.id) into ids
    from public.quiz_questions l join public.question_bank b on b.id = l.question_bank_id
    where l.quiz_id = p_quiz and b.teacher_id = quiz.teacher_id and upper(b.type) = 'MCQ';
  if quiz.choice_set_count is not null or quiz.is_random or quiz.question_count < 1
    or cardinality(ids) is distinct from quiz.question_count
    or (select count(*) from public.quiz_questions where quiz_id = p_quiz) <> quiz.question_count
    or (select count(distinct id) from unnest(ids) id) <> quiz.question_count then
    raise exception 'Paper quizzes require a fixed set of unique MCQ questions.';
  end if;
  return ids;
end $$;

create or replace function student_sso_private.omr_check_layout(
  p_quiz uuid, p_booklet text, p_fields jsonb, p_key jsonb, p_sections jsonb
) returns integer language plpgsql stable security definer set search_path = '' as $$
declare
  ids uuid[] := student_sso_private.omr_fixed_questions(p_quiz);
  code text;
  field_map jsonb;
  field text;
  mapping jsonb;
  key_item jsonb;
  id_list uuid[];
  attempt jsonb;
  first_question integer;
  last_question integer;
  attempt_limit integer;
  used_questions integer[] := '{}';
  allowed integer := cardinality(ids);
begin
  if jsonb_typeof(p_fields) is distinct from 'object' or jsonb_typeof(p_key) is distinct from 'object'
    or (select count(*) from jsonb_object_keys(p_fields)) not between 1 and 4
    or (p_booklet is null and (p_fields - 'default' <> '{}'::jsonb or not p_fields ? 'default'))
    or (p_booklet is not null and p_fields ? 'default') then
    raise exception 'Define a printed question map for each booklet.';
  end if;
  for code, field_map in select * from jsonb_each(p_fields) loop
    if (code <> 'default' and code !~ '^[A-D]$') or jsonb_typeof(field_map) is distinct from 'object'
      or jsonb_typeof(p_key->code) is distinct from 'object' then
      raise exception 'Each booklet needs a question map and answer key.';
    end if;
    id_list := '{}';
    for field, mapping in select * from jsonb_each(field_map) loop
      if field !~ '^q[1-9][0-9]{0,2}$' or substring(field from 2)::int > cardinality(ids)
        or not coalesce((mapping->>'question_id')::uuid = any(ids), false) then
        raise exception 'Mapped question must be in this quiz and within its printed question count.';
      end if;
      if mapping ? 'options' and (jsonb_typeof(mapping->'options') is distinct from 'object'
        or (select array_agg(key order by key) from jsonb_each(mapping->'options'))
           is distinct from array['A','B','C','D']
        or (select array_agg(value order by value) from jsonb_each_text(mapping->'options'))
           is distinct from array['A','B','C','D']) then
        raise exception 'A booklet option map must arrange A, B, C and D exactly once.';
      end if;
      id_list := array_append(id_list, (mapping->>'question_id')::uuid);
      key_item := p_key->code->(mapping->>'question_id');
      if jsonb_typeof(key_item->'correct_options') is distinct from 'array'
        or coalesce(key_item->>'selection_mode', '') not in ('all', 'any') then
        raise exception 'Each printed question needs an answer key.';
      end if;
      if jsonb_array_length(key_item->'correct_options') not between 1 and 4
        or exists (select 1 from jsonb_array_elements_text(key_item->'correct_options') opt
          where opt is null or opt not in ('A','B','C','D'))
        or (select count(distinct opt) from jsonb_array_elements_text(key_item->'correct_options') opt)
           <> jsonb_array_length(key_item->'correct_options') then
        raise exception 'Use one or more distinct correct options from A to D.';
      end if;
    end loop;
    if (select array_agg(id order by id) from unnest(id_list) u(id)) is distinct from ids then
      raise exception 'Map each question in the quiz exactly once per booklet.';
    end if;
  end loop;
  if jsonb_typeof(p_sections) is distinct from 'array' then
    raise exception 'Attempt limits must be entered as sections.';
  end if;
  for attempt in select value from jsonb_array_elements(p_sections) loop
    first_question := (attempt->>'first')::integer;
    last_question := (attempt->>'last')::integer;
    attempt_limit := (attempt->>'limit')::integer;
    if not coalesce(first_question >= 1 and last_question between first_question and cardinality(ids)
      and attempt_limit between 1 and last_question - first_question + 1, false)
      or exists (select 1 from unnest(used_questions) n where n between first_question and last_question) then
      raise exception 'Attempt-limited sections must be valid and cannot overlap.';
    end if;
    used_questions := used_questions || array(select generate_series(first_question, last_question));
    allowed := allowed - (last_question - first_question + 1 - attempt_limit);
  end loop;
  return allowed;
end $$;

create or replace function public.save_quiz_omr_layout(p_quiz uuid, p_layout jsonb)
returns public.quiz_omr_layouts language plpgsql security definer set search_path = '' as $$
declare
  school uuid := student_sso_private.omr_teacher_school(p_quiz);
  layout public.quiz_omr_layouts;
  template text := btrim(p_layout->>'template_name');
  roll text := coalesce(nullif(btrim(p_layout->>'roll_field'), ''), 'Roll_no');
  booklet text := nullif(btrim(p_layout->>'booklet_field'), '');
  sections jsonb := coalesce(p_layout->'attempt_sections', '[]'::jsonb);
begin
  if template is null or template !~ '^[A-Za-z0-9_-]{1,80}$'
    or roll !~ '^[A-Za-z0-9_-]{1,80}$'
    or (booklet is not null and (booklet !~ '^[A-Za-z0-9_-]{1,80}$' or booklet = roll)) then
    raise exception 'Choose a valid template and distinct roll and booklet fields.';
  end if;
  perform student_sso_private.omr_check_layout(p_quiz, booklet, p_layout->'question_fields', p_layout->'answer_key', sections);
  insert into public.quiz_omr_layouts (quiz_id, school_id, created_by, template_name, roll_field, roll_digits,
      booklet_field, question_fields, answer_key, attempt_sections, points_correct, points_wrong, points_skipped)
    values (p_quiz, school, auth.uid(), template, roll, (p_layout->>'roll_digits')::int,
      booklet, p_layout->'question_fields', p_layout->'answer_key', sections,
      coalesce((p_layout->>'points_correct')::int, 3), coalesce((p_layout->>'points_wrong')::int, -1),
      coalesce((p_layout->>'points_skipped')::int, 0))
    on conflict (quiz_id) do update set template_name = excluded.template_name, roll_field = excluded.roll_field,
      roll_digits = excluded.roll_digits, booklet_field = excluded.booklet_field,
      question_fields = excluded.question_fields, answer_key = excluded.answer_key, attempt_sections = excluded.attempt_sections,
      points_correct = excluded.points_correct, points_wrong = excluded.points_wrong,
      points_skipped = excluded.points_skipped, updated_at = now()
    where quiz_omr_layouts.school_id = school and quiz_omr_layouts.created_by = auth.uid()
    returning * into layout;
  if not found then raise exception 'The saved layout belongs to another school or teacher.'; end if;
  return layout;
end $$;

create or replace function public.import_omr_batch_v2(p_batch uuid, p_quiz uuid, p_assignment uuid, p_students jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  assigned public.quiz_section_assignments := student_sso_private.omr_require_assignment(p_quiz, p_assignment);
  receipt public.omr_import_batches;
  layout public.quiz_omr_layouts;
  sheet jsonb;
  student public.students;
  roll text;
  code text;
  answers jsonb;
  field_map jsonb;
  field text;
  mapping jsonb;
  question public.question_bank;
  key_item jsonb;
  expected text[];
  selected text[];
  raw_answer text;
  attempt jsonb;
  attempt_limit_reached boolean;
  extra_blank boolean;
  outcome text;
  mark integer;
  max_questions integer;
  marks integer;
  snapshot jsonb;
  result_id uuid;
  result_count integer := 0;
  ignored_answers integer := 0;
begin
  if p_batch is null then raise exception 'A batch ID is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_batch::text, 0));
  select * into receipt from public.omr_import_batches where id = p_batch;
  if found then
    if receipt.user_id is distinct from auth.uid() or receipt.quiz_id is distinct from p_quiz
      or receipt.assignment_id is distinct from p_assignment or receipt.payload is distinct from p_students then
      raise exception 'Batch ID already used with different content.';
    end if;
    return jsonb_build_object('imported', receipt.imported, 'replayed', true, 'extra_answers', receipt.extra_answers);
  end if;
  if jsonb_typeof(p_students) is distinct from 'array' or octet_length(p_students::text) > 4194304 then
    raise exception 'Send a batch of student sheets.';
  end if;
  if jsonb_array_length(p_students) not between 1 and 200 then
    raise exception 'A batch must contain 1 to 200 student sheets.';
  end if;
  select * into layout from public.quiz_omr_layouts l where
    (l.quiz_id, l.school_id, l.created_by) = (p_quiz, assigned.school_id, auth.uid()) for share;
  if not found then raise exception 'Save the paper layout before importing sheets.'; end if;
  max_questions := student_sso_private.omr_check_layout(p_quiz, layout.booklet_field,
    layout.question_fields, layout.answer_key, layout.attempt_sections);
  insert into public.omr_import_batches (id, user_id, quiz_id, payload, school_id, assignment_id, academic_year, class, section)
    values (p_batch, auth.uid(), p_quiz, p_students, assigned.school_id, assigned.id,
      assigned.academic_year, assigned.class, assigned.section);

  for sheet in select value from jsonb_array_elements(p_students) loop
    if sheet ? 'layout_revision' and (sheet->>'layout_revision')::timestamptz is distinct from layout.updated_at then
      raise exception 'The layout changed after review. Reload the saved layout and review the sheets again.';
    end if;
    roll := trim(sheet->>'roll_number');
    if roll is null or roll !~ '^[0-9]+$' or length(roll) > layout.roll_digits then
      raise exception 'Each sheet needs a numeric roll number that fits its template.';
    end if;
    select s.* into student from public.student_section_enrollments e
      join public.students s on s.id = e.student_id and s.school_id = e.school_id
      where (e.school_id, e.academic_year, e.class, e.section) =
        (assigned.school_id, assigned.academic_year, assigned.class, assigned.section)
        and e.status = 'active' and s.status = 'active'
        and public.section_roll_key(e.roll_number) = public.section_roll_key(roll);
    if not found then raise exception 'Roll number % was not found in the assigned class section.', roll; end if;

    if layout.booklet_field is null then code := 'default';
    else code := upper(btrim(sheet->>'booklet_code')); end if;
    field_map := layout.question_fields->code;
    if field_map is null then raise exception 'Each sheet needs a booklet code from the saved layout.'; end if;
    answers := sheet->'answers';
    if jsonb_typeof(answers) is distinct from 'object' then raise exception 'Each sheet needs its printed answers.'; end if;
    if (select array_agg(key order by key) from jsonb_object_keys(answers) key)
      is distinct from (select array_agg(key order by key) from jsonb_object_keys(field_map) key)
      or exists (select 1 from jsonb_each(answers) a
        where jsonb_typeof(a.value) <> 'string' or a.value #>> '{}' !~ '^[A-D]{0,4}$') then
      raise exception 'Include each mapped field once, using option letters A to D or a blank string.';
    end if;

    marks := 0;
    snapshot := '[]'::jsonb;
    for field, mapping in select * from jsonb_each(field_map) order by substring(key from 2)::int loop
      select * into strict question from public.question_bank b where b.id = (mapping->>'question_id')::uuid;
      raw_answer := answers->>field;
      key_item := layout.answer_key->code->(question.id::text);
      select array_agg(opt order by opt) into expected from jsonb_array_elements_text(key_item->'correct_options') opt;
      select array_agg(distinct coalesce(mapping->'options'->>opt, opt) order by coalesce(mapping->'options'->>opt, opt))
        into selected from regexp_split_to_table(raw_answer, '') opt where opt <> '';
      attempt_limit_reached := false;
      extra_blank := false;
      select value into attempt from jsonb_array_elements(layout.attempt_sections)
        where substring(field from 2)::int between (value->>'first')::int and (value->>'last')::int;
      if found then
        if raw_answer <> '' then
          select count(*) >= (attempt->>'limit')::int into attempt_limit_reached
            from jsonb_each_text(answers) previous
            where previous.value <> '' and substring(previous.key from 2)::int >= (attempt->>'first')::int
              and substring(previous.key from 2)::int < substring(field from 2)::int;
        else
          select count(*) filter (where item.value <> '') +
            count(*) filter (where item.value = '' and substring(item.key from 2)::int < substring(field from 2)::int)
            >= (attempt->>'limit')::int into extra_blank
            from jsonb_each_text(answers) item
            where substring(item.key from 2)::int between (attempt->>'first')::int and (attempt->>'last')::int;
        end if;
      end if;
      if attempt_limit_reached then
        mark := 0; outcome := 'over_limit'; ignored_answers := ignored_answers + 1;
      elsif extra_blank then
        mark := 0; outcome := 'unrequired';
      elsif selected is null then
        mark := layout.points_skipped; outcome := 'skipped';
      elsif selected = expected or (key_item->>'selection_mode' = 'any' and selected <@ expected) then
        mark := layout.points_correct; outcome := 'correct';
      else
        mark := layout.points_wrong; outcome := 'wrong';
      end if;
      marks := marks + mark;
      snapshot := snapshot || jsonb_build_array(jsonb_build_object(
        'quiz_id', p_quiz, 'question_bank_id', question.id, 'question_text', question.question_text,
        'student_answer', coalesce(array_to_string(selected, ''), ''), 'question_type', 'MCQ',
        'question_order', substring(field from 2)::int, 'marks_assigned', mark, 'omr_outcome', outcome,
        'printed_option', raw_answer, 'omr_correct_options', to_jsonb(expected), 'attachments', '[]'::jsonb
      ));
    end loop;

    insert into public.student_results (quiz_id, student_name, admission_number, score, total_questions,
      response_snapshot, school_id, student_id, source, omr_batch_id, max_score)
    values (p_quiz, student.name, student.admission_number, marks, jsonb_array_length(snapshot),
      snapshot, assigned.school_id, student.id, 'omr', p_batch, max_questions * layout.points_correct)
    on conflict (quiz_id, student_id) do nothing returning id into result_id;
    if not found then raise exception 'Roll number % already has a result for this quiz.', roll; end if;
    insert into public.student_responses (quiz_id, student_result_id, student_name, question_text, question_bank_id,
      student_answer, question_type, marks_assigned, question_order, school_id, student_id)
    select p_quiz, result_id, student.name, item->>'question_text', (item->>'question_bank_id')::uuid,
      item->>'student_answer', 'MCQ', (item->>'marks_assigned')::int, (item->>'question_order')::int,
      assigned.school_id, student.id from jsonb_array_elements(snapshot) item;
    result_count := result_count + 1;
  end loop;
  update public.omr_import_batches set imported = result_count, extra_answers = ignored_answers where id = p_batch;
  return jsonb_build_object('imported', result_count, 'replayed', false, 'extra_answers', ignored_answers);
end $$;

-- Keep the applied 005 checksum and online behavior intact. Add OMR metadata to existing responses.
do $$
begin
  if to_regprocedure('student_sso_private.levelup_student_action_v5(uuid,uuid,text,jsonb)') is null then
    alter function student_sso_private.levelup_student_action(uuid,uuid,text,jsonb) rename to levelup_student_action_v5;
  end if;
end $$;
create or replace function student_sso_private.levelup_student_action(
  p_school uuid, p_student uuid, p_action text, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  omr_result public.student_results;
begin
  if p_action = 'review' then
    perform student_sso_private.require_active_student(p_school, p_student);
    select r.* into omr_result from public.student_results r join public.quizzes q on q.id = r.quiz_id
      where r.school_id = p_school and r.student_id = p_student and r.source = 'omr'
        and (r.quiz_id::text = p_payload->>'quiz_id' or upper(q.access_code) = upper(btrim(p_payload->>'access_code')));
    if found then
      return jsonb_build_object('source', 'omr', 'submitted', true, 'result_id', omr_result.id,
        'title', (select q.title from public.quizzes q where q.id = omr_result.quiz_id),
        'score', omr_result.score, 'total_questions', omr_result.total_questions, 'max_score', omr_result.max_score);
    end if;
  end if;
  result := student_sso_private.levelup_student_action_v5(p_school, p_student, p_action, p_payload);
  if p_action = 'history' then
    return jsonb_set(result, '{regular}', coalesce((
      select jsonb_agg(e.item || jsonb_build_object('source', coalesce(r.source, 'online'), 'max_score', r.max_score) order by e.ord)
      from jsonb_array_elements(result->'regular') with ordinality e(item, ord)
      left join public.student_results r on r.id = (e.item->>'result_id')::uuid
        and r.school_id = p_school and r.student_id = p_student
    ), '[]'::jsonb));
  elsif result ? 'result_id' then
    select * into omr_result from public.student_results r where r.id = (result->>'result_id')::uuid
      and r.school_id = p_school and r.student_id = p_student and r.source = 'omr';
    if found then return result || jsonb_build_object('source', 'omr', 'max_score', omr_result.max_score); end if;
  end if;
  return result;
end $$;

revoke all on function student_sso_private.omr_teacher_school(uuid),
  student_sso_private.omr_require_assignment(uuid, uuid), student_sso_private.omr_fixed_questions(uuid),
  student_sso_private.omr_check_layout(uuid, text, jsonb, jsonb, jsonb),
  student_sso_private.levelup_student_action_v5(uuid, uuid, text, jsonb)
  from public, anon, authenticated, technikh_sso_runtime;
revoke all on function student_sso_private.levelup_student_action(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function student_sso_private.levelup_student_action(uuid, uuid, text, jsonb) to technikh_sso_runtime;
revoke all on function public.omr_quiz_sections(uuid), public.assign_omr_quiz(uuid, text, text, text),
  public.omr_section_roster(uuid, uuid), public.save_quiz_omr_layout(uuid, jsonb),
  public.import_omr_batch_v2(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.omr_quiz_sections(uuid), public.assign_omr_quiz(uuid, text, text, text),
  public.omr_section_roster(uuid, uuid), public.save_quiz_omr_layout(uuid, jsonb),
  public.import_omr_batch_v2(uuid, uuid, uuid, jsonb) to authenticated;
notify pgrst, 'reload schema';
