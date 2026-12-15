-- TEST-DATA CUTOVER: discards Slide Studio test cloud rows and old share links.
-- The migration runner requires CONFIRM_TEST_DATA_RESET=true and applies this once.
create table if not exists public.slide_studio_presentations (
  id uuid not null,title text not null,slide_count integer not null check(slide_count between 1 and 500),
  document jsonb not null,version integer not null default 1 check(version>0),
  updated_at timestamptz not null default now(),share_token uuid
);
delete from public.slide_studio_presentations;
alter table public.slide_studio_presentations drop constraint if exists slide_studio_presentations_pkey;
alter table public.slide_studio_presentations drop column if exists admission_key;
alter table public.slide_studio_presentations add column if not exists school_id uuid not null;
alter table public.slide_studio_presentations add column if not exists student_id uuid not null;
alter table public.slide_studio_presentations add column if not exists share_token uuid;
alter table public.slide_studio_presentations add primary key(school_id,student_id,id);
alter table public.slide_studio_presentations add constraint slide_studio_document_id_unique unique(id);
alter table public.slide_studio_presentations add constraint slide_studio_student_school_fk
  foreign key(school_id,student_id) references public.students(school_id,id) on delete cascade;
create unique index if not exists slide_studio_share_token_unique on public.slide_studio_presentations(share_token) where share_token is not null;
alter table public.slide_studio_presentations enable row level security;
revoke all on public.slide_studio_presentations from public,anon,authenticated,technikh_sso_runtime;

create or replace function student_sso_private.slide_studio_student_action(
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
  slides integer;
  saved public.slide_studio_presentations;
begin
  perform student_sso_private.require_active_student(p_school_id,p_student_id);

  if p_action = 'list' then
    return coalesce((select jsonb_agg(jsonb_build_object(
      'id', s.id, 'title', s.title, 'slide_count', s.slide_count,
      'version', s.version, 'updated_at', s.updated_at
    ) order by s.updated_at desc, s.id) from public.slide_studio_presentations s
      where s.school_id = p_school_id and s.student_id = p_student_id), '[]'::jsonb);
  end if;

  if p_action not in ('load', 'save') or p_action is null then
    raise exception 'Unknown cloud action.' using errcode = '22023';
  end if;
  destination := (p_payload->>'id')::uuid;
  if destination is null then raise exception 'A presentation ID is required.' using errcode = '22023'; end if;

  if p_action = 'load' then
    select * into saved from public.slide_studio_presentations s
      where s.school_id = p_school_id and s.student_id = p_student_id and s.id = destination;
    if not found then raise exception 'Cloud presentation not found.' using errcode = 'P0002'; end if;
    return jsonb_build_object('id', saved.id, 'document', saved.document,
      'version', saved.version, 'updated_at', saved.updated_at);
  end if;

  doc := p_payload->'document';
  if jsonb_typeof(doc) is distinct from 'object' or doc->'schemaVersion' is distinct from '1'::jsonb
      or jsonb_typeof(doc->'presentation') is distinct from 'object'
      or jsonb_typeof(doc->'assets') is distinct from 'array'
      or jsonb_typeof(doc->'presentation'->'slides') is distinct from 'array' then
    raise exception 'Invalid presentation document.' using errcode = '22023';
  end if;
  slides := jsonb_array_length(doc->'presentation'->'slides');
  if slides not between 1 and 500 then
    raise exception 'A presentation must contain between 1 and 500 slides.' using errcode = '22023';
  end if;
  if octet_length(doc::text) > 41943040 then
    raise exception 'This presentation is too large for cloud saving (40 MB maximum). Export a PPTX backup instead.' using errcode = '22023';
  end if;
  doc_title := left(coalesce(nullif(btrim(doc->'presentation'->>'title'), ''), 'My presentation'), 200);
  expected_version := (p_payload->>'expected_version')::integer;
  if expected_version is null then
    insert into public.slide_studio_presentations(school_id,student_id,id,title,slide_count,document)
      values(p_school_id,p_student_id,destination,doc_title,slides,doc)
      on conflict do nothing returning * into saved;
  else
    update public.slide_studio_presentations s set title=doc_title, slide_count=slides,
      document=doc, version=s.version+1, updated_at=clock_timestamp()
      where s.school_id=p_school_id and s.student_id=p_student_id and s.id=destination and s.version=expected_version
      returning s.* into saved;
  end if;
  if not found then
    raise exception 'cloud_conflict: A newer cloud copy is available. Open it or save a new copy.' using errcode = '40001';
  end if;
  return jsonb_build_object('id', saved.id, 'version', saved.version, 'updated_at', saved.updated_at);
end;
$$;

create or replace function student_sso_private.slide_studio_share_action(p_school uuid,p_student uuid,p_action text,p_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved public.slide_studio_presentations;
begin
  perform student_sso_private.require_active_student(p_school,p_student);
  if p_action='share' then
    update public.slide_studio_presentations s set share_token=coalesce(s.share_token,gen_random_uuid())
    where s.school_id=p_school and s.student_id=p_student and s.id=p_id returning s.* into saved;
  elsif p_action='unshare' then
    update public.slide_studio_presentations s set share_token=null
    where s.school_id=p_school and s.student_id=p_student and s.id=p_id returning s.* into saved;
  else raise exception 'Invalid share action.' using errcode='22023';end if;
  if not found then raise exception 'Presentation unavailable.' using errcode='P0002';end if;
  return jsonb_build_object('id',saved.id,'share_token',saved.share_token,'version',saved.version);
end $$;
create or replace function student_sso_private.slide_studio_read_shared(p_id uuid,p_share_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare saved public.slide_studio_presentations;shared_document jsonb;
begin
  if p_share_token is null then raise exception 'Presentation unavailable.' using errcode='P0002';end if;
  select s.* into saved from public.slide_studio_presentations s
  join public.students u on u.id=s.student_id and u.school_id=s.school_id
  where s.id=p_id and s.share_token=p_share_token and u.status='active';
  if not found then raise exception 'Presentation unavailable.' using errcode='P0002';end if;
  shared_document:=jsonb_set(saved.document,'{presentation,slides}',
    (select coalesce(jsonb_agg(item.value-'notes' order by item.ordinality),'[]'::jsonb)
    from jsonb_array_elements(saved.document->'presentation'->'slides') with ordinality item(value,ordinality)));
  return jsonb_build_object('id',saved.id,'document',shared_document,'version',saved.version,'updated_at',saved.updated_at);
end $$;
revoke all on function student_sso_private.slide_studio_student_action(uuid,uuid,text,jsonb),
  student_sso_private.slide_studio_share_action(uuid,uuid,text,uuid),student_sso_private.slide_studio_read_shared(uuid,uuid) from public,anon,authenticated;
grant execute on function student_sso_private.slide_studio_student_action(uuid,uuid,text,jsonb),
  student_sso_private.slide_studio_share_action(uuid,uuid,text,uuid),student_sso_private.slide_studio_read_shared(uuid,uuid) to technikh_sso_runtime;
-- Disable the old public student verification/write bypasses during coordinated cutover.
do $$ declare fn text;begin
  foreach fn in array array['public.choice_student_identity(text,text)','public.slide_studio_student_action(text,text,text,jsonb)',
    'public.slide_studio_share_action(text,text,text,uuid)','public.slide_studio_read_shared(uuid,uuid)'] loop
    if to_regprocedure(fn) is not null then execute 'revoke all on function '||fn||' from public,anon,authenticated';end if;
  end loop;
end $$;
notify pgrst,'reload schema';
