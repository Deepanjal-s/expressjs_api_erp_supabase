-- HTML Studio private cloud storage. Follows 003_slide_studio_uuid_cloud.sql:
-- rows are owned by (school_id, student_id), browser roles have no access, and
-- only technikh_sso_runtime may call the action function. Additive: no data is discarded.
create table if not exists public.html_studio_projects (
  school_id uuid not null,
  student_id uuid not null,
  id uuid not null,
  title text not null,
  document jsonb not null,
  version integer not null default 1 check(version>0),
  updated_at timestamptz not null default now(),
  primary key(school_id,student_id,id),
  constraint html_studio_document_id_unique unique(id),
  constraint html_studio_student_school_fk
    foreign key(school_id,student_id) references public.students(school_id,id) on delete cascade
);
alter table public.html_studio_projects enable row level security;
revoke all on public.html_studio_projects from public,anon,authenticated,technikh_sso_runtime;

-- Document shape: {"schemaVersion":1,"title":"...","files":{"html":"...","css":"...","js":"..."}}
create or replace function student_sso_private.html_studio_student_action(
  p_school_id uuid,
  p_student_id uuid,
  p_action text,
  p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  destination uuid;
  expected_version integer;
  doc jsonb;
  doc_title text;
  saved public.html_studio_projects;
begin
  perform student_sso_private.require_active_student(p_school_id,p_student_id);

  if p_action = 'list' then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'id', s.id, 'title', s.title, 'version', s.version, 'updated_at', s.updated_at
    ) order by s.updated_at desc, s.id) from public.html_studio_projects s
      where s.school_id = p_school_id and s.student_id = p_student_id), '[]'::jsonb);
  end if;

  if p_action not in ('load', 'save') or p_action is null then
    raise exception 'Unknown cloud action.' using errcode = '22023';
  end if;
  begin
    destination := (p_payload->>'id')::uuid;
  exception when invalid_text_representation then
    raise exception 'A valid project ID is required.' using errcode = '22023';
  end;
  if destination is null then raise exception 'A project ID is required.' using errcode = '22023'; end if;

  if p_action = 'load' then
    select * into saved from public.html_studio_projects s
      where s.school_id = p_school_id and s.student_id = p_student_id and s.id = destination;
    if not found then raise exception 'Cloud project not found.' using errcode = 'P0002'; end if;
    return jsonb_build_object('id', saved.id, 'document', saved.document,
      'version', saved.version, 'updated_at', saved.updated_at);
  end if;

  doc := p_payload->'document';
  if jsonb_typeof(doc) is distinct from 'object' or doc->'schemaVersion' is distinct from '1'::jsonb
      or jsonb_typeof(doc->'files') is distinct from 'object'
      or jsonb_typeof(doc->'files'->'html') is distinct from 'string'
      or jsonb_typeof(doc->'files'->'css') is distinct from 'string'
      or jsonb_typeof(doc->'files'->'js') is distinct from 'string' then
    raise exception 'Invalid HTML Studio document.' using errcode = '22023';
  end if;
  if octet_length(doc::text) > 2097152 then
    raise exception 'This project is too large for cloud saving (2 MB maximum).' using errcode = '22023';
  end if;
  doc_title := left(coalesce(nullif(btrim(doc->>'title'), ''), 'My project'), 200);
  begin
    expected_version := (p_payload->>'expected_version')::integer;
  exception when invalid_text_representation then
    raise exception 'Invalid expected version.' using errcode = '22023';
  end;
  if expected_version is null then
    insert into public.html_studio_projects(school_id,student_id,id,title,document)
      values(p_school_id,p_student_id,destination,doc_title,doc)
      on conflict do nothing returning * into saved;
  else
    update public.html_studio_projects s set title=doc_title, document=doc,
      version=s.version+1, updated_at=clock_timestamp()
      where s.school_id=p_school_id and s.student_id=p_student_id and s.id=destination and s.version=expected_version
      returning s.* into saved;
  end if;
  if not found then
    raise exception 'cloud_conflict: A newer cloud copy is available. Open it or save a new copy.' using errcode = '40001';
  end if;
  return jsonb_build_object('id', saved.id, 'version', saved.version, 'updated_at', saved.updated_at);
end;
$$;

revoke all on function student_sso_private.html_studio_student_action(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function student_sso_private.html_studio_student_action(uuid,uuid,text,jsonb) to technikh_sso_runtime;
