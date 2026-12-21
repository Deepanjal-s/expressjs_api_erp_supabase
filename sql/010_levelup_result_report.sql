-- Apply after 009. The migration runner supplies the transaction.
-- Students open their own single-result report (LevelUp report.html in student mode).
-- New levelup action 'result_report' with payload {result_id}. Everything else passes through unchanged.
-- The result must belong to the session's school AND the session's student. A missing row, a bad id
-- and someone else's row all raise the same 'Result not found.' so nobody can tell them apart.
do $$
begin
  if to_regprocedure('student_sso_private.levelup_student_action_v9(uuid,uuid,text,jsonb)') is null then
    alter function student_sso_private.levelup_student_action(uuid,uuid,text,jsonb) rename to levelup_student_action_v9;
  end if;
end $$;

create or replace function student_sso_private.levelup_result_report(p_school uuid, p_student uuid, p_payload jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  wanted text := btrim(coalesce(p_payload->>'result_id', ''));
  res public.student_results;
  quiz_title text;
  responses jsonb := '[]'::jsonb;
  question_ids uuid[];
  questions jsonb;
  layout jsonb;
  sections jsonb := '[]'::jsonb;
begin
  perform student_sso_private.require_active_student(p_school, p_student);
  if wanted !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Result not found.';
  end if;
  select r.* into res from public.student_results r
    where r.id = wanted::uuid and r.school_id = p_school and r.student_id = p_student;
  if not found then raise exception 'Result not found.'; end if;

  select q.title into quiz_title from public.quizzes q where q.id = res.quiz_id;

  -- Online results saved without a snapshot: fall back to the student's own response rows.
  if jsonb_typeof(res.response_snapshot) is distinct from 'array' or jsonb_array_length(res.response_snapshot) = 0 then
    select coalesce(jsonb_agg(jsonb_build_object('question_bank_id', x.question_bank_id, 'question_text', x.question_text,
        'student_answer', x.student_answer, 'question_type', x.question_type, 'marks_assigned', x.marks_assigned,
        'question_order', x.question_order) order by x.question_order nulls last, x.created_at), '[]'::jsonb)
      into responses from public.student_responses x
      where x.student_result_id = res.id and x.student_id = p_student;
  end if;

  -- Only the questions this student was marked on, and only if they belong to this quiz.
  select array_agg(distinct (e->>'question_bank_id')::uuid) into question_ids
    from jsonb_array_elements(case when jsonb_typeof(res.response_snapshot) = 'array' then res.response_snapshot else '[]'::jsonb end || responses) e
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
      from public.quiz_omr_layouts l where l.quiz_id = res.quiz_id and l.school_id = p_school;
    -- The student's own class section only: an assignment for this quiz that matches one of their enrollments.
    select coalesce(jsonb_agg(distinct jsonb_build_object('academic_year', a.academic_year, 'class', a.class, 'section', a.section)), '[]'::jsonb)
      into sections from public.quiz_section_assignments a
      join public.student_section_enrollments e on
        (e.school_id, e.academic_year, e.class, e.section) = (a.school_id, a.academic_year, a.class, a.section)
      where a.quiz_id = res.quiz_id and a.school_id = p_school and e.student_id = p_student;
  end if;

  return jsonb_build_object(
    'result', jsonb_build_object('id', res.id, 'quiz_id', res.quiz_id, 'source', res.source, 'score', res.score,
      'total_questions', res.total_questions, 'max_score', res.max_score, 'completed_at', res.completed_at,
      'student_name', res.student_name, 'admission_number', res.admission_number,
      'response_snapshot', coalesce(res.response_snapshot, '[]'::jsonb)),
    'title', quiz_title,
    'responses', responses,
    'questions', questions,
    'layout', layout,
    'sections', sections);
end $$;

create or replace function student_sso_private.levelup_student_action(
  p_school uuid, p_student uuid, p_action text, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if p_action = 'result_report' then
    return student_sso_private.levelup_result_report(p_school, p_student, coalesce(p_payload, '{}'::jsonb));
  end if;
  return student_sso_private.levelup_student_action_v9(p_school, p_student, p_action, p_payload);
end $$;

revoke all on function student_sso_private.levelup_result_report(uuid, uuid, jsonb),
  student_sso_private.levelup_student_action_v9(uuid, uuid, text, jsonb)
  from public, anon, authenticated, technikh_sso_runtime;
revoke all on function student_sso_private.levelup_student_action(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function student_sso_private.levelup_student_action(uuid, uuid, text, jsonb) to technikh_sso_runtime;
notify pgrst, 'reload schema';
