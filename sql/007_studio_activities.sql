-- LevelUp teachers assign work to a Ledger section. Snapshot the roster so later
-- enrollment changes do not alter a teacher's historical progress report.
create table student_sso_private.studio_activities (
 id uuid primary key default gen_random_uuid(),
 school_id uuid not null references public.schools,
 teacher_id uuid not null references auth.users,
 title text not null check(length(trim(title)) between 1 and 200),
 instructions text not null check(length(trim(instructions)) between 1 and 12000),
 studio text not null check(studio in ('html','slide')),
 deadline timestamptz not null,
 section_assignment uuid not null references public.quiz_section_assignments,
 template text not null check(length(template) between 1 and 8388608)
);
create table student_sso_private.studio_activity_work (
 activity_id uuid not null references student_sso_private.studio_activities on delete cascade,
 student_id uuid not null references public.students(id),
 work text check(length(work) between 1 and 8388608),
 submitted_at timestamptz,
 feedback text check(length(feedback)<=12000),
 revision_until timestamptz,
 primary key(activity_id,student_id)
);
revoke all on student_sso_private.studio_activities,student_sso_private.studio_activity_work from public,anon,authenticated,technikh_sso_runtime;

create function public.studio_teacher_activity(p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 a student_sso_private.studio_activities;
 assignment public.quiz_section_assignments;
begin
 if auth.uid() is null then raise exception 'Sign in first'; end if;
 if p_action='create' then
  assignment:=public.assign_omr_quiz((p->>'quiz')::uuid,p->>'year',p->>'class',p->>'section');
  if (p->>'deadline')::timestamptz<=now() then raise exception 'Choose a future deadline'; end if;
  insert into student_sso_private.studio_activities(school_id,teacher_id,section_assignment,title,instructions,studio,deadline,template)
   values(assignment.school_id,auth.uid(),assignment.id,p->>'title',p->>'instructions',p->>'studio',(p->>'deadline')::timestamptz,p->>'template') returning * into a;
  insert into student_sso_private.studio_activity_work(activity_id,student_id)
   select a.id,e.student_id from public.student_section_enrollments e join public.students s on s.id=e.student_id and s.school_id=e.school_id
   where (e.school_id,e.academic_year,e.class,e.section)=(assignment.school_id,assignment.academic_year,assignment.class,assignment.section)
   and e.status='active' and s.status='active';
  if not found then raise exception 'No active students in this section'; end if;
  return to_jsonb(a.id);
 elsif p_action='list' then
  return coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title,'studio',studio,'deadline',deadline) order by deadline desc)
   from student_sso_private.studio_activities where teacher_id=auth.uid()),'[]');
 end if;
 select * into strict a from student_sso_private.studio_activities where id=(p->>'id')::uuid and teacher_id=auth.uid();
 if p_action='progress' then
  return coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'submitted',w.submitted_at,'feedback',w.feedback,'revision_until',w.revision_until) order by s.name,s.id)
   from student_sso_private.studio_activity_work w join public.students s on s.id=w.student_id where w.activity_id=a.id),'[]');
 elsif p_action='download' then
  return (select to_jsonb(work) from student_sso_private.studio_activity_work where activity_id=a.id and student_id=(p->>'student')::uuid);
 elsif p_action='feedback' then
  update student_sso_private.studio_activity_work set feedback=nullif(trim(p->>'feedback'),''),revision_until=(p->>'revision_until')::timestamptz
   where activity_id=a.id and student_id=(p->>'student')::uuid and submitted_at=(p->>'submitted')::timestamptz;
  if not found then raise exception 'Refresh the submission before reviewing'; end if;
  return 'true';
 end if;
 raise exception 'Unknown teacher action';
end $$;
revoke all on function public.studio_teacher_activity(text,jsonb) from public,anon;
grant execute on function public.studio_teacher_activity(text,jsonb) to authenticated;

create function student_sso_private.studio_activity_action(p_school uuid,p_student uuid,p_action text,p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a student_sso_private.studio_activities;
begin
 perform student_sso_private.require_active_student(p_school,p_student);
 if p_action='activities' then
  return coalesce((select jsonb_agg(jsonb_build_object('id',a1.id,'title',a1.title,'instructions',a1.instructions,'deadline',a1.deadline,'submitted',w.submitted_at,'feedback',w.feedback,'revision_until',w.revision_until) order by a1.deadline)
   from student_sso_private.studio_activity_work w join student_sso_private.studio_activities a1 on a1.id=w.activity_id
   where w.student_id=p_student and a1.school_id=p_school and a1.studio=p->>'studio'),'[]');
 end if;
 select a1.* into strict a from student_sso_private.studio_activities a1 join student_sso_private.studio_activity_work w on w.activity_id=a1.id
 where a1.id=(p->>'id')::uuid and a1.school_id=p_school and w.student_id=p_student;
 if p_action='activity_template' then return to_jsonb(a.template); end if;
 if p_action='activity_submit' and p->>'work' is not null then
  update student_sso_private.studio_activity_work set work=p->>'work',submitted_at=clock_timestamp()
   where activity_id=a.id and student_id=p_student and greatest(a.deadline,revision_until)>=clock_timestamp()
   and submitted_at is not distinct from (p->>'previous')::timestamptz;
  if not found then raise exception 'Deadline passed or this submission changed. Refresh your activities.'; end if;
  return 'true';
 end if;
 raise exception 'Unknown student activity action';
end $$;
revoke all on function student_sso_private.studio_activity_action(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function student_sso_private.studio_activity_action(uuid,uuid,text,jsonb) to technikh_sso_runtime;
notify pgrst,'reload schema';
