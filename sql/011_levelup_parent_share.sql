-- Apply after 009 (pgcrypto in schema extensions) and 006. Does not need 010. The migration runner supplies the transaction.
-- Parent share links for one LevelUp quiz report: report.html?pin=<school PIN>#share=<token>.
-- The token is 32 random bytes in base64url (43 characters). Only its sha256 (hex) is stored, so the database
-- never holds a usable link. The PIN only chooses the school; the token alone opens exactly one result.
-- Teachers (Supabase Auth) make and revoke links for results of quizzes they own, as on the Reports page.
-- Parents read through the SSO backend only (technikh_sso_runtime); anon and authenticated cannot read.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists student_sso_private.levelup_report_shares (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references public.student_results(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days',
  revoked_at timestamptz
);
create index if not exists levelup_report_shares_result_idx on student_sso_private.levelup_report_shares(result_id);
revoke all on student_sso_private.levelup_report_shares from public, anon, authenticated, technikh_sso_runtime;

-- The signed-in teacher must own the result's quiz. A missing result and someone else's result look the same.
create or replace function student_sso_private.levelup_share_owned_result(p_result_id uuid)
returns public.student_results language plpgsql stable security definer set search_path = '' as $$
declare
  res public.student_results;
begin
  if auth.uid() is not null and p_result_id is not null then
    select r.* into res from public.student_results r
      join public.quizzes q on q.id = r.quiz_id
      where r.id = p_result_id and q.teacher_id = auth.uid();
  end if;
  if res.id is null then
    raise exception 'Only the teacher who owns this quiz can share this report.' using errcode = '42501';
  end if;
  return res;
end $$;

-- Returns the new link token once. Only its hash is kept.
create or replace function public.create_report_share(p_result_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  res public.student_results := student_sso_private.levelup_share_owned_result(p_result_id);
  token text := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
  saved student_sso_private.levelup_report_shares;
begin
  insert into student_sso_private.levelup_report_shares(result_id, token_hash, created_by)
    values (res.id, encode(sha256(convert_to(token, 'UTF8')), 'hex'), auth.uid())
    returning * into saved;
  return jsonb_build_object('token', token, 'expires_at', saved.expires_at);
end $$;

-- Stops every link for this result at once (any teacher's link, as long as the caller owns the quiz).
create or replace function public.revoke_report_shares(p_result_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  res public.student_results := student_sso_private.levelup_share_owned_result(p_result_id);
  stopped integer;
begin
  update student_sso_private.levelup_report_shares s set revoked_at = now()
    where s.result_id = res.id and s.revoked_at is null;
  get diagnostics stopped = row_count;
  return jsonb_build_object('revoked', stopped);
end $$;

-- What a parent sees: one result, the quiz title, the questions with the key, the marking rule, the student's
-- name and class section, and the link's expiry. No phone, admission number, teacher id or other students.
-- Returns null for anything that is not a live link (unknown, expired, revoked, student left, quiz changed owner).
create or replace function student_sso_private.levelup_read_shared_report(p_token_hash text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  share student_sso_private.levelup_report_shares;
  res public.student_results;
  quiz_title text;
  snapshot jsonb;
  responses jsonb := '[]'::jsonb;
  question_ids uuid[];
  questions jsonb;
  layout jsonb;
  sections jsonb := '[]'::jsonb;
  keep text[] := array['question_bank_id', 'question_text', 'student_answer', 'question_type', 'question_order',
    'marks_assigned', 'omr_outcome', 'omr_correct_options'];
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then return null; end if;
  select s.* into share from student_sso_private.levelup_report_shares s
    where s.token_hash = p_token_hash and s.revoked_at is null and s.expires_at > now();
  if not found then return null; end if;
  select r.* into res from public.student_results r
    join public.quizzes q on q.id = r.quiz_id and q.teacher_id = share.created_by
    where r.id = share.result_id;
  if not found then return null; end if;
  if res.student_id is not null and not exists
    (select 1 from public.students u where u.id = res.student_id and u.status = 'active') then
    return null;
  end if;

  select q.title into quiz_title from public.quizzes q where q.id = res.quiz_id;

  -- Only the answer fields the report needs (no attachments, printed options or other keys).
  select coalesce(jsonb_agg((select coalesce(jsonb_object_agg(k.key, k.value), '{}'::jsonb)
        from jsonb_each(e.value) k where k.key = any(keep)) order by e.ordinality), '[]'::jsonb)
    into snapshot
    from jsonb_array_elements(case when jsonb_typeof(res.response_snapshot) = 'array' then res.response_snapshot else '[]'::jsonb end)
      with ordinality e(value, ordinality)
    where jsonb_typeof(e.value) = 'object';

  -- Online results saved without a snapshot: the saved response rows of this result.
  if jsonb_array_length(snapshot) = 0 then
    select coalesce(jsonb_agg(jsonb_build_object('question_bank_id', x.question_bank_id, 'question_text', x.question_text,
        'student_answer', x.student_answer, 'question_type', x.question_type, 'marks_assigned', x.marks_assigned,
        'question_order', x.question_order) order by x.question_order nulls last, x.created_at), '[]'::jsonb)
      into responses from public.student_responses x
      where x.student_result_id = res.id;
  end if;

  -- Only the questions this result was marked on, and only if they belong to this quiz.
  select array_agg(distinct (e->>'question_bank_id')::uuid) into question_ids
    from jsonb_array_elements(snapshot || responses) e
    where e->>'question_bank_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'type', b.type, 'question_text', b.question_text,
      'option_a', b.option_a, 'option_b', b.option_b, 'option_c', b.option_c, 'option_d', b.option_d,
      'correct_option', b.correct_option, 'syllabus_tag', b.syllabus_tag) order by b.id), '[]'::jsonb)
    into questions from public.question_bank b
    where b.id = any(coalesce(question_ids, '{}'))
      and exists (select 1 from public.quiz_questions l where l.quiz_id = res.quiz_id and l.question_bank_id = b.id);

  if res.source = 'omr' then
    select jsonb_build_object('points_correct', l.points_correct, 'points_wrong', l.points_wrong,
        'points_skipped', l.points_skipped) into layout
      from public.quiz_omr_layouts l where l.quiz_id = res.quiz_id;
  end if;
  -- The student's class section for this quiz: an assigned section the student is enrolled in.
  if res.student_id is not null then
    select coalesce(jsonb_agg(distinct jsonb_build_object('academic_year', a.academic_year, 'class', a.class, 'section', a.section)), '[]'::jsonb)
      into sections from public.quiz_section_assignments a
      join public.student_section_enrollments e on
        (e.school_id, e.academic_year, e.class, e.section) = (a.school_id, a.academic_year, a.class, a.section)
      where a.quiz_id = res.quiz_id and e.student_id = res.student_id;
  end if;

  return jsonb_build_object(
    'result', jsonb_build_object('source', res.source, 'score', res.score, 'total_questions', res.total_questions,
      'max_score', res.max_score, 'completed_at', res.completed_at, 'student_name', res.student_name,
      'response_snapshot', snapshot),
    'title', quiz_title,
    'responses', responses,
    'questions', questions,
    'layout', layout,
    'sections', sections,
    'expires_at', share.expires_at);
end $$;

revoke all on function student_sso_private.levelup_share_owned_result(uuid),
  public.create_report_share(uuid), public.revoke_report_shares(uuid),
  student_sso_private.levelup_read_shared_report(text)
  from public, anon, authenticated, technikh_sso_runtime;
grant execute on function public.create_report_share(uuid), public.revoke_report_shares(uuid) to authenticated;
grant execute on function student_sso_private.levelup_read_shared_report(text) to technikh_sso_runtime;
notify pgrst, 'reload schema';
