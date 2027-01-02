-- HTML Studio question picker, second part: the answers of a set that was worked on without internet.
-- Apply after 018. Safe to run twice. No table changes. public.student_app_action is redefined with one more branch:
-- after running 008, 013 or 018 again, run this file again too.
--
-- Student action (app htmlstudio):
--   question_upload {set_id, otp, answers:{<question id>: answer}, started_at, finished_at}   {set} with the marks, or {problem}
--   problem: otp (wrong Submit OTP) or released (staff freed the set). The answers are saved once: sending again changes
--   nothing and gives the same marks. A late upload is accepted. started_at and finished_at are the times of the PC.
-- Staff: public.studio_question_results(<round id>) for the teacher who made the round: times, lateness, answers, marks.
do $$ begin
  if to_regprocedure('student_sso_private.studio_set_view(uuid)') is null then
    raise exception 'Apply 018_studio_question_picker.sql before 019.';
  end if;
end $$;

create or replace function student_sso_private.studio_question_upload(p_school uuid,p_student uuid,p_action text,p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s student_sso_private.studio_question_sets;v_otp text;v_id uuid;v_started timestamptz;v_finished timestamptz;
begin
  perform student_sso_private.require_active_student(p_school,p_student);
  begin
    v_id:=(p->>'set_id')::uuid;v_started:=(p->>'started_at')::timestamptz;v_finished:=(p->>'finished_at')::timestamptz;
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
    raise exception 'Invalid upload.' using errcode='22023';
  end;
  if p_action is distinct from 'question_upload' or v_id is null or v_started is null or v_finished is null or v_finished<v_started
    or jsonb_typeof(p->'answers') is distinct from 'object' or octet_length(p::text)>5000000 then
    raise exception 'Invalid upload.' using errcode='22023';
  end if;
  select x.* into s from student_sso_private.studio_question_sets x
    where x.id=v_id and x.school_id=p_school and x.student_id=p_student for update;
  if not found then raise exception 'This set is not yours.' using errcode='P0002';end if;
  if s.uploaded_at is null then
    if s.released_at is not null then return '{"problem":"released"}';end if;
    select r.submit_otp into strict v_otp from student_sso_private.studio_question_rounds r where r.id=s.round_id;
    if v_otp is distinct from btrim(p->>'otp') then return '{"problem":"otp"}';end if;
    -- An answer that is missing or has an odd shape counts as wrong. It never stops the upload of the others.
    update student_sso_private.studio_question_picks k set answer=nullif(p->'answers'->(q.id::text),'null'),
        correct=student_sso_private.studio_answer_right(q,nullif(p->'answers'->(q.id::text),'null'))
      from student_sso_private.studio_questions q where k.set_id=s.id and q.id=k.question_id;
    update student_sso_private.studio_question_sets x set started_at=v_started,finished_at=v_finished,uploaded_at=clock_timestamp() where x.id=s.id;
  end if;
  return jsonb_build_object('set',student_sso_private.studio_set_view(s.id));
end $$;

create or replace function public.studio_question_results(p_round uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_minutes integer;
begin
  perform public.studio_teacher_questions('sets',jsonb_build_object('id',p_round)); -- refuses everyone but the teacher of this round
  select r.minutes into strict v_minutes from student_sso_private.studio_question_rounds r where r.id=p_round;
  return coalesce((select jsonb_agg(jsonb_build_object('student',t.id,'name',t.name,'admission_number',t.admission_number,
      'reserved_at',x.reserved_at,'started_at',x.started_at,'finished_at',x.finished_at,'uploaded_at',x.uploaded_at,
      -- Whole minutes between the end of the time on the PC and the upload.
      'late_minutes',greatest(0,floor(extract(epoch from x.uploaded_at-x.started_at)/60)-v_minutes),
      'right',(select count(*) from student_sso_private.studio_question_picks k where k.set_id=x.id and k.correct),
      'questions',(select jsonb_agg(jsonb_build_object('ref',q.ref,'title',q.title,'type',q.type,'answer',k.answer,'correct',k.correct,
        'right_answer',q.answer) order by k.place) from student_sso_private.studio_question_picks k
        join student_sso_private.studio_questions q on q.id=k.question_id where k.set_id=x.id)) order by t.name,t.id)
    from student_sso_private.studio_question_sets x join public.students t on t.id=x.student_id
    where x.round_id=p_round and (x.released_at is null or x.uploaded_at is not null)),'[]');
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
  elsif app='htmlstudio' and action='question_upload' then return student_sso_private.studio_question_upload(v_school,v_student,action,payload);
  elsif app='htmlstudio' then return student_sso_private.html_studio_student_action(v_school,v_student,action,payload);
  elsif app='levelup' and action in ('activities','activity_template','activity_submit') then
    return student_sso_private.studio_activity_action(v_school,v_student,action,payload);
  elsif app='levelup' then return student_sso_private.levelup_student_action(v_school,v_student,action,payload);
  elsif app='librarytracker' then return student_sso_private.library_student_action(v_school,v_student,action,payload);
  end if;
  raise exception 'Cloud storage for this app is not configured.' using errcode='42883';
exception when serialization_failure then raise exception '%',sqlerrm using errcode='PT409';
end $$;

revoke all on function student_sso_private.studio_question_upload(uuid,uuid,text,jsonb),public.studio_question_results(uuid)
  from public,anon,authenticated,technikh_sso_runtime;
grant execute on function student_sso_private.studio_question_upload(uuid,uuid,text,jsonb) to technikh_sso_runtime;
grant execute on function public.studio_question_results(uuid) to authenticated;
-- create or replace keeps the 008 grants on student_app_action (anon only); restate them in case.
revoke all on function public.student_app_action(text,text,text,jsonb) from public,authenticated,technikh_sso_runtime;
grant execute on function public.student_app_action(text,text,text,jsonb) to anon;
do $$ begin
  if exists(select 1 from pg_roles where rolname='service_role') then
    revoke all on function public.student_app_action(text,text,text,jsonb),public.studio_question_results(uuid) from service_role;
  end if;
end $$;
notify pgrst,'reload schema';
