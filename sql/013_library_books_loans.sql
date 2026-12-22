-- Library Tracker books, copies, loans and reservations on the school's own project. Apply after 010/012
-- (011 is independent: this file neither needs nor changes it). The migration runner supplies the transaction.
-- Safe to run twice. Additive: no existing table or row changes, except that public.student_app_action
-- (from 008) is redefined with one more branch, app = 'librarytracker'; every other branch is unchanged.
--
-- Tables (all in public, all with school_id = the Ledger school):
--   library_books        one title (title, author, isbn, tags). Books with the same non-empty ISBN are one book.
--   library_copies       one physical copy, accession_no unique per school, status available | archived.
--                        "On loan" is not a status: a copy is on loan while it has an open loan.
--   library_loans        copy -> public.students, issued_at, due_at (default issued_at + 14 days), returned_at,
--                        issued_by. At most one open loan (returned_at is null) per copy. No fines.
--   library_reservations book -> student, pending | approved | issued | cancelled. At most one open
--                        (pending or approved) reservation per student and book. Approving does not hold a copy;
--                        public.library_issue_reservation() makes the loan and marks the reservation issued.
--                        Reservations never expire.
--   Every table has legacy_id (unique per school when set) for the one-time import from the browser.
--
-- Who can do what:
--   Librarians and admins: a signed-in Supabase user with an active app_access row for this school with
--     app_name 'library' and role librarian/admin/super_admin, or app_name 'ledger' and role admin/super_admin
--     (the same rule the Library Tracker's librarian sign-in uses). They select/insert/update/delete all four
--     tables through RLS and call library_issue_reservation and library_import_local.
--   Everyone else (anon, other signed-in users, the SSO runtime role): no table access at all.
--   Students have no Supabase login. The SSO server calls student_sso_private.library_student_action with the
--     school and student from the signed-in session (databaseUrl schools), or public.student_app_action with the
--     session token (schools without databaseUrl). Actions:
--       catalog            books with free-copy counts, never who has a copy
--       my_loans           the student's own loans, open first, then history (newest 200)
--       my_reservations    the student's own reservations (newest 200)
--       reserve            {book_id}: the book must exist in this school; no second open reservation for it
--       cancel_reservation {reservation_id}: only the student's own pending reservation
--
-- Import: select public.library_import_local(payload, dry_run) as a librarian. Payload shape (all arrays optional,
-- ids are the browser's own string ids, unknown keys are ignored):
--   {
--     "books":        [{"id":"b_1","title":"…","author":"…","isbn":"…","tags":["…"],"status":"available|borrowed|archived",
--                       "accessionNo":"optional, defaults to the local id"}],
--     "students":     [{"id":"s_1","admissionNumber":"…"}],
--     "loans":        [{"id":"tx_1","bookId":"b_1","studentId":"s_1","issuedAt":"ISO","dueAt":"ISO or null","returnedAt":"ISO or null"}],
--     "reservations": [{"id":"res_1","bookId":"b_1","studentId":"s_1","status":"pending|approved|issued|cancelled","createdAt":"ISO"}]
--   }
--   Each local book becomes one copy (legacy_id = its id). Its book is a new library_books row, or the existing
--   book with the same non-empty ISBN (digits and X only, so "978-0-13…" and "9780 13…" match). Students are
--   matched to public.students.admission_number in this school, through students[].admissionNumber or, when the
--   local id is not listed, the local id itself (the old CSV import used the admission number as the id).
--   Loans and reservations of unmatched students are skipped and their local ids returned. Local borrow/return
--   transactions are paired into loans by the browser before the call.
--   Returns {dry_run, books_new, books_duplicate, books_merged_isbn, copies_new, copies_duplicate, copies_conflict,
--   loans_new, loans_duplicate, loans_unmatched_student, loans_unmatched_book, loans_conflict, reservations_new,
--   reservations_duplicate, reservations_unmatched_student, reservations_unmatched_book, reservations_conflict,
--   skipped_invalid, unmatched_students:[local ids]}. dry_run=true changes nothing (the same work runs and is
--   rolled back). A real run is one transaction. Matching is on legacy_id, so running it again inserts nothing.

do $$
begin
  if to_regclass('public.students') is null or to_regclass('public.schools') is null then
    raise exception 'Apply the Ledger migrations (public.schools, public.students) and 001-010 before 013.';
  end if;
  if to_regprocedure('public.student_app_action(text,text,text,jsonb)') is null then
    raise exception 'Apply 008_student_rpc_sessions.sql before 013.';
  end if;
end $$;

create or replace function public.library_isbn_key(p_isbn text) returns text
language sql immutable set search_path='' as $$ select upper(regexp_replace(coalesce(p_isbn,''),'[^0-9Xx]','','g')) $$;

create table if not exists public.library_books (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  title text not null check (btrim(title)<>'' and length(title)<=500),
  author text check (author is null or length(author)<=300),
  isbn text check (isbn is null or length(isbn)<=40),
  tags text[] not null default '{}',
  legacy_id text check (legacy_id is null or length(legacy_id) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id,id)
);
create unique index if not exists library_books_legacy on public.library_books(school_id,legacy_id) where legacy_id is not null;
create unique index if not exists library_books_isbn on public.library_books(school_id,public.library_isbn_key(isbn)) where public.library_isbn_key(isbn)<>'';
create index if not exists library_books_title on public.library_books(school_id,lower(title));

create table if not exists public.library_copies (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  book_id uuid not null,
  accession_no text not null check (btrim(accession_no)<>'' and length(accession_no)<=100),
  status text not null default 'available' check (status in ('available','archived')),
  legacy_id text check (legacy_id is null or length(legacy_id) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id,id),
  unique (school_id,accession_no),
  foreign key (school_id,book_id) references public.library_books(school_id,id) on delete restrict
);
create unique index if not exists library_copies_legacy on public.library_copies(school_id,legacy_id) where legacy_id is not null;
create index if not exists library_copies_book on public.library_copies(book_id);

-- Loans keep their history, so a student with loans cannot be deleted (Ledger marks students inactive instead).
create table if not exists public.library_loans (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  copy_id uuid not null,
  student_id uuid not null,
  issued_at timestamptz not null default now(),
  due_at timestamptz not null,
  returned_at timestamptz,
  issued_by uuid,
  legacy_id text check (legacy_id is null or length(legacy_id) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (school_id,id),
  foreign key (school_id,copy_id) references public.library_copies(school_id,id) on delete restrict,
  foreign key (school_id,student_id) references public.students(school_id,id) on delete restrict
);
create unique index if not exists library_loans_one_open on public.library_loans(copy_id) where returned_at is null;
create unique index if not exists library_loans_legacy on public.library_loans(school_id,legacy_id) where legacy_id is not null;
create index if not exists library_loans_student on public.library_loans(school_id,student_id,issued_at desc);

create table if not exists public.library_reservations (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null,
  book_id uuid not null,
  student_id uuid not null,
  status text not null default 'pending' check (status in ('pending','approved','issued','cancelled')),
  loan_id uuid,
  decided_by uuid,
  legacy_id text check (legacy_id is null or length(legacy_id) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (school_id,book_id) references public.library_books(school_id,id) on delete restrict,
  foreign key (school_id,student_id) references public.students(school_id,id) on delete restrict,
  foreign key (school_id,loan_id) references public.library_loans(school_id,id) on delete restrict
);
create unique index if not exists library_reservations_one_open on public.library_reservations(school_id,student_id,book_id)
  where status in ('pending','approved');
create unique index if not exists library_reservations_legacy on public.library_reservations(school_id,legacy_id) where legacy_id is not null;
create index if not exists library_reservations_book on public.library_reservations(school_id,book_id,status);

-- updated_at on every change; due date and issuer defaults; an archived copy cannot start a loan.
create or replace function student_sso_private.library_touch() returns trigger
language plpgsql set search_path='' as $$ begin new.updated_at:=now();return new;end $$;

create or replace function student_sso_private.library_loan_defaults() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.issued_at is null then new.issued_at:=now();end if;
  if new.due_at is null then new.due_at:=new.issued_at+interval '14 days';end if;
  if tg_op='INSERT' and new.issued_by is null and new.legacy_id is null then new.issued_by:=auth.uid();end if;
  if new.returned_at is null and (tg_op='INSERT' or old.copy_id is distinct from new.copy_id or old.returned_at is not null)
     and exists(select 1 from public.library_copies c where c.id=new.copy_id and c.status='archived') then
    raise exception 'This copy is archived and cannot be issued.';
  end if;
  return new;
end $$;

do $$ declare t text;begin
  foreach t in array array['library_books','library_copies','library_loans','library_reservations'] loop
    execute format('drop trigger if exists %I on public.%I',t||'_touch',t);
    execute format('create trigger %I before update on public.%I for each row execute function student_sso_private.library_touch()',t||'_touch',t);
  end loop;
end $$;
drop trigger if exists library_loans_defaults on public.library_loans;
create trigger library_loans_defaults before insert or update on public.library_loans
  for each row execute function student_sso_private.library_loan_defaults();

-- plpgsql so that it is only resolved when called (test databases without app_access can still apply 013).
create or replace function public.has_library_access(p_school uuid default null)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare v_school uuid;
begin
  if auth.uid() is null then return false;end if;
  v_school:=public.ledger_school_id();
  if p_school is not null and p_school is distinct from v_school then return false;end if;
  return exists(select 1 from public.app_access a
    where a.user_id=auth.uid() and a.is_active=true and a.school_id=v_school
      and ((a.app_name='library' and a.app_role in ('librarian','admin','super_admin'))
        or (a.app_name='ledger' and a.app_role in ('admin','super_admin'))));
end $$;

do $$ declare t text;begin
  foreach t in array array['library_books','library_copies','library_loans','library_reservations'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated,technikh_sso_runtime',t);
    execute format('grant select,insert,update,delete on public.%I to authenticated',t);
    execute format('drop policy if exists library_manage on public.%I',t);
    execute format('create policy library_manage on public.%I for all to authenticated using (public.has_library_access(school_id)) with check (public.has_library_access(school_id))',t);
  end loop;
  if exists(select 1 from pg_roles where rolname='service_role') then
    execute 'grant select,insert,update,delete on public.library_books,public.library_copies,public.library_loans,public.library_reservations to service_role';
  end if;
end $$;

-- Librarian: issue an approved (or pending) reservation on a free copy of that book. One step, so the loan
-- and the reservation status never disagree.
create or replace function public.library_issue_reservation(p_reservation uuid,p_copy uuid,p_due_at timestamptz default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_school uuid:=public.ledger_school_id();v_res public.library_reservations;v_copy public.library_copies;v_loan public.library_loans;
begin
  if not public.has_library_access(v_school) then raise exception 'Library access required.' using errcode='42501';end if;
  select * into v_res from public.library_reservations x where x.id=p_reservation and x.school_id=v_school for update;
  if not found or v_res.status not in ('pending','approved') then raise exception 'This reservation cannot be issued.';end if;
  select * into v_copy from public.library_copies x where x.id=p_copy and x.school_id=v_school for update;
  if not found or v_copy.book_id<>v_res.book_id then raise exception 'Choose a copy of the reserved book.';end if;
  if v_copy.status<>'available' or exists(select 1 from public.library_loans x where x.copy_id=v_copy.id and x.returned_at is null) then
    raise exception 'This copy is not available.';
  end if;
  insert into public.library_loans(school_id,copy_id,student_id,due_at,issued_by)
    values(v_school,v_copy.id,v_res.student_id,p_due_at,auth.uid()) returning * into v_loan;
  update public.library_reservations set status='issued',loan_id=v_loan.id,decided_by=auth.uid() where id=v_res.id;
  return to_jsonb(v_loan);
end $$;

-- Students (through the SSO server only). School and student always come from the session.
create or replace function student_sso_private.library_student_action(p_school uuid,p_student uuid,p_action text,p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_id text;v_book uuid;v_res public.library_reservations;v_open integer;
  uuid_re constant text:='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  gone constant text:='Reservation not found or it can no longer be cancelled.';
begin
  perform student_sso_private.require_active_student(p_school,p_student);
  p_payload:=coalesce(p_payload,'{}'::jsonb);
  if p_action='catalog' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'title',q.title,'author',q.author,'isbn',q.isbn,'tags',to_jsonb(q.tags),
        'copies',q.copies,'available',q.available) order by lower(q.title),q.id) from (
      select b.id,b.title,b.author,b.isbn,b.tags,count(c.id) copies,count(c.id) filter(where l.id is null) available
      from public.library_books b join public.library_copies c on c.book_id=b.id and c.school_id=b.school_id and c.status='available'
        left join public.library_loans l on l.copy_id=c.id and l.returned_at is null
      where b.school_id=p_school group by b.id order by lower(b.title),b.id limit 5000) q),'[]'::jsonb);
  elsif p_action='my_loans' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'book_id',q.book_id,'title',q.title,'author',q.author,'accession_no',q.accession_no,
        'issued_at',q.issued_at,'due_at',q.due_at,'returned_at',q.returned_at,'overdue',q.returned_at is null and q.due_at<now())
        order by q.returned_at is not null,q.issued_at desc) from (
      select l.id,b.id book_id,b.title,b.author,c.accession_no,l.issued_at,l.due_at,l.returned_at
      from public.library_loans l join public.library_copies c on c.id=l.copy_id join public.library_books b on b.id=c.book_id
      where l.school_id=p_school and l.student_id=p_student
      order by l.returned_at is not null,l.issued_at desc limit 200) q),'[]'::jsonb);
  elsif p_action='my_reservations' then
    return coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'book_id',q.book_id,'title',q.title,'author',q.author,'status',q.status,
        'created_at',q.created_at,'updated_at',q.updated_at) order by q.created_at desc) from (
      select r.id,b.id book_id,b.title,b.author,r.status,r.created_at,r.updated_at
      from public.library_reservations r join public.library_books b on b.id=r.book_id
      where r.school_id=p_school and r.student_id=p_student order by r.created_at desc limit 200) q),'[]'::jsonb);
  elsif p_action='reserve' then
    v_id:=btrim(coalesce(p_payload->>'book_id',''));
    if v_id!~uuid_re then raise exception 'Book not found.';end if;
    select b.id into v_book from public.library_books b where b.id=v_id::uuid and b.school_id=p_school;
    if v_book is null then raise exception 'Book not found.';end if;
    -- Serialises one student's reservations, so the open-reservation limit holds under parallel requests.
    perform pg_advisory_xact_lock(hashtextextended('library-reserve:'||p_student::text,0));
    select count(*) into v_open from public.library_reservations x where x.school_id=p_school and x.student_id=p_student and x.status in ('pending','approved');
    if v_open>=10 then raise exception 'You already have 10 open reservations. Cancel one first.';end if;
    begin
      insert into public.library_reservations(school_id,book_id,student_id) values(p_school,v_book,p_student) returning * into v_res;
    exception when unique_violation then raise exception 'You already have an open reservation for this book.';end;
    return jsonb_build_object('id',v_res.id,'book_id',v_res.book_id,'status',v_res.status,'created_at',v_res.created_at);
  elsif p_action='cancel_reservation' then
    v_id:=btrim(coalesce(p_payload->>'reservation_id',''));
    if v_id!~uuid_re then raise exception '%',gone;end if;
    update public.library_reservations x set status='cancelled'
      where x.id=v_id::uuid and x.school_id=p_school and x.student_id=p_student and x.status='pending' returning * into v_res;
    if v_res.id is null then raise exception '%',gone;end if;
    return jsonb_build_object('id',v_res.id,'book_id',v_res.book_id,'status',v_res.status,'updated_at',v_res.updated_at);
  end if;
  raise exception 'Unknown library action.';
end $$;

-- One-time import from the browser (see the header for the payload). Runs as the librarian's school only.
create or replace function public.library_import_local(payload jsonb,dry_run boolean default true)
returns jsonb language plpgsql volatile security definer set search_path='' set statement_timeout='120s' as $$
declare
  v_school uuid:=public.ledger_school_id();
  n jsonb:=jsonb_build_object('books_new',0,'books_duplicate',0,'books_merged_isbn',0,'copies_new',0,'copies_duplicate',0,'copies_conflict',0,
    'loans_new',0,'loans_duplicate',0,'loans_unmatched_student',0,'loans_unmatched_book',0,'loans_conflict',0,
    'reservations_new',0,'reservations_duplicate',0,'reservations_unmatched_student',0,'reservations_unmatched_book',0,'reservations_conflict',0,
    'skipped_invalid',0);
  unmatched text[]:='{}';admission jsonb:='{}';archived text[]:='{}';
  e jsonb;v_id text;v_key text;v_book uuid;v_copy uuid;v_student uuid;v_status text;v_acc text;v_tags text[];
begin
  if not public.has_library_access(v_school) then raise exception 'Library access required.' using errcode='42501';end if;
  if jsonb_typeof(payload) is distinct from 'object' then raise exception 'The import must be a JSON object.';end if;
  for v_key in select unnest(array['books','students','loans','reservations']) loop
    if payload ? v_key and jsonb_typeof(payload->v_key)<>'array' then raise exception '% must be a list.',v_key;end if;
    if jsonb_array_length(coalesce(payload->v_key,'[]'))>50000 then raise exception 'Too many % in one import.',v_key;end if;
  end loop;
  for e in select value from jsonb_array_elements(coalesce(payload->'students','[]')) loop
    if jsonb_typeof(e)='object' and nullif(btrim(e->>'id'),'') is not null and nullif(btrim(e->>'admissionNumber'),'') is not null then
      admission:=admission||jsonb_build_object(btrim(e->>'id'),btrim(e->>'admissionNumber'));
    end if;
  end loop;
  begin
    -- Books and copies.
    for e in select value from jsonb_array_elements(coalesce(payload->'books','[]')) loop
      v_id:=btrim(e->>'id');
      if jsonb_typeof(e)<>'object' or coalesce(v_id,'')='' or length(v_id)>200 or coalesce(btrim(e->>'title'),'')='' then
        n:=jsonb_set(n,'{skipped_invalid}',to_jsonb((n->>'skipped_invalid')::int+1));continue;
      end if;
      if exists(select 1 from public.library_copies c where c.school_id=v_school and c.legacy_id=v_id) then
        n:=jsonb_set(n,'{books_duplicate}',to_jsonb((n->>'books_duplicate')::int+1));
        n:=jsonb_set(n,'{copies_duplicate}',to_jsonb((n->>'copies_duplicate')::int+1));continue;
      end if;
      v_acc:=left(coalesce(nullif(btrim(e->>'accessionNo'),''),v_id),100);
      if exists(select 1 from public.library_copies c where c.school_id=v_school and c.accession_no=v_acc) then
        n:=jsonb_set(n,'{copies_conflict}',to_jsonb((n->>'copies_conflict')::int+1));continue;
      end if;
      v_book:=null;
      select b.id into v_book from public.library_books b where b.school_id=v_school and b.legacy_id=v_id;
      if v_book is null and public.library_isbn_key(e->>'isbn')<>'' then
        select b.id into v_book from public.library_books b where b.school_id=v_school and public.library_isbn_key(b.isbn)=public.library_isbn_key(e->>'isbn');
        if v_book is not null then n:=jsonb_set(n,'{books_merged_isbn}',to_jsonb((n->>'books_merged_isbn')::int+1));end if;
      end if;
      if v_book is null then
        v_tags:=case when jsonb_typeof(e->'tags')='array' then array(select left(btrim(t),100) from jsonb_array_elements_text(e->'tags') t where btrim(t)<>'')
                     when jsonb_typeof(e->'tags')='string' then array(select left(btrim(t),100) from regexp_split_to_table(e->>'tags','[;,]') t where btrim(t)<>'')
                     else '{}' end;
        insert into public.library_books(school_id,title,author,isbn,tags,legacy_id)
          values(v_school,left(btrim(e->>'title'),500),left(nullif(btrim(e->>'author'),''),300),left(nullif(btrim(e->>'isbn'),''),40),v_tags,v_id)
          returning id into v_book;
        n:=jsonb_set(n,'{books_new}',to_jsonb((n->>'books_new')::int+1));
      end if;
      insert into public.library_copies(school_id,book_id,accession_no,legacy_id) values(v_school,v_book,v_acc,v_id);
      n:=jsonb_set(n,'{copies_new}',to_jsonb((n->>'copies_new')::int+1));
      if e->>'status'='archived' then archived:=archived||v_id;end if;
    end loop;
    -- Loans: oldest first, so a copy's earlier (returned) loans go in before its open one.
    for e in select value from jsonb_array_elements(coalesce(payload->'loans','[]')) order by value->>'issuedAt' nulls first loop
      v_id:=btrim(e->>'id');
      if jsonb_typeof(e)<>'object' or coalesce(v_id,'')='' or length(v_id)>200 then
        n:=jsonb_set(n,'{skipped_invalid}',to_jsonb((n->>'skipped_invalid')::int+1));continue;
      end if;
      if exists(select 1 from public.library_loans l where l.school_id=v_school and l.legacy_id=v_id) then
        n:=jsonb_set(n,'{loans_duplicate}',to_jsonb((n->>'loans_duplicate')::int+1));continue;
      end if;
      select s.id into v_student from public.students s
        where s.school_id=v_school and s.admission_number=coalesce(admission->>btrim(e->>'studentId'),btrim(e->>'studentId'));
      if v_student is null then
        n:=jsonb_set(n,'{loans_unmatched_student}',to_jsonb((n->>'loans_unmatched_student')::int+1));
        if coalesce(btrim(e->>'studentId'),'')<>'' and not btrim(e->>'studentId')=any(unmatched) then unmatched:=unmatched||btrim(e->>'studentId');end if;
        continue;
      end if;
      select c.id into v_copy from public.library_copies c where c.school_id=v_school and c.legacy_id=btrim(e->>'bookId');
      if v_copy is null then n:=jsonb_set(n,'{loans_unmatched_book}',to_jsonb((n->>'loans_unmatched_book')::int+1));continue;end if;
      begin
        insert into public.library_loans(school_id,copy_id,student_id,issued_at,due_at,returned_at,legacy_id)
          values(v_school,v_copy,v_student,coalesce((e->>'issuedAt')::timestamptz,now()),(e->>'dueAt')::timestamptz,(e->>'returnedAt')::timestamptz,v_id);
        n:=jsonb_set(n,'{loans_new}',to_jsonb((n->>'loans_new')::int+1));
      exception
        when unique_violation then n:=jsonb_set(n,'{loans_conflict}',to_jsonb((n->>'loans_conflict')::int+1));
        when invalid_datetime_format or datetime_field_overflow then n:=jsonb_set(n,'{skipped_invalid}',to_jsonb((n->>'skipped_invalid')::int+1));
      end;
    end loop;
    -- Reservations.
    for e in select value from jsonb_array_elements(coalesce(payload->'reservations','[]')) loop
      v_id:=btrim(e->>'id');v_status:=coalesce(nullif(e->>'status',''),'pending');
      if jsonb_typeof(e)<>'object' or coalesce(v_id,'')='' or length(v_id)>200 or v_status not in ('pending','approved','issued','cancelled') then
        n:=jsonb_set(n,'{skipped_invalid}',to_jsonb((n->>'skipped_invalid')::int+1));continue;
      end if;
      if exists(select 1 from public.library_reservations r where r.school_id=v_school and r.legacy_id=v_id) then
        n:=jsonb_set(n,'{reservations_duplicate}',to_jsonb((n->>'reservations_duplicate')::int+1));continue;
      end if;
      select s.id into v_student from public.students s
        where s.school_id=v_school and s.admission_number=coalesce(admission->>btrim(e->>'studentId'),btrim(e->>'studentId'));
      if v_student is null then
        n:=jsonb_set(n,'{reservations_unmatched_student}',to_jsonb((n->>'reservations_unmatched_student')::int+1));
        if coalesce(btrim(e->>'studentId'),'')<>'' and not btrim(e->>'studentId')=any(unmatched) then unmatched:=unmatched||btrim(e->>'studentId');end if;
        continue;
      end if;
      select c.book_id into v_book from public.library_copies c where c.school_id=v_school and c.legacy_id=btrim(e->>'bookId');
      if v_book is null then n:=jsonb_set(n,'{reservations_unmatched_book}',to_jsonb((n->>'reservations_unmatched_book')::int+1));continue;end if;
      begin
        insert into public.library_reservations(school_id,book_id,student_id,status,legacy_id,created_at)
          values(v_school,v_book,v_student,v_status,v_id,coalesce((e->>'createdAt')::timestamptz,now()));
        n:=jsonb_set(n,'{reservations_new}',to_jsonb((n->>'reservations_new')::int+1));
      exception
        when unique_violation then n:=jsonb_set(n,'{reservations_conflict}',to_jsonb((n->>'reservations_conflict')::int+1));
        when invalid_datetime_format or datetime_field_overflow then n:=jsonb_set(n,'{skipped_invalid}',to_jsonb((n->>'skipped_invalid')::int+1));
      end;
    end loop;
    -- Archive last, so old loans of archived copies still import.
    update public.library_copies c set status='archived' where c.school_id=v_school and c.legacy_id=any(archived);
    if dry_run then raise exception using errcode='P0D01',message='dry run';end if;
  exception when sqlstate 'P0D01' then null; -- dry run: undo every change above, keep the counts
  end;
  return n||jsonb_build_object('dry_run',dry_run,'unmatched_students',to_jsonb(unmatched[1:1000]));
end $$;

-- Schools without databaseUrl: the 008 dispatcher, unchanged except for the librarytracker branch.
create or replace function public.student_app_action(session_token text,app text,action text,payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' set statement_timeout='30s' as $$
declare v_school uuid;v_student uuid;
begin
  select v.school_id,v.student_id into v_school,v_student from student_sso_private.rpc_live_session(session_token) v;
  if v_student is null then raise exception 'Student session is unavailable.' using errcode='42501';end if;
  if app='slidestudio' then return student_sso_private.slide_studio_student_action(v_school,v_student,action,payload);
  elsif app='htmlstudio' then return student_sso_private.html_studio_student_action(v_school,v_student,action,payload);
  elsif app='levelup' and action in ('activities','activity_template','activity_submit') then
    return student_sso_private.studio_activity_action(v_school,v_student,action,payload);
  elsif app='levelup' then return student_sso_private.levelup_student_action(v_school,v_student,action,payload);
  elsif app='librarytracker' then return student_sso_private.library_student_action(v_school,v_student,action,payload);
  end if;
  raise exception 'Cloud storage for this app is not configured.' using errcode='42883';
exception when serialization_failure then raise exception '%',sqlerrm using errcode='PT409';
end $$;

revoke all on function student_sso_private.library_touch(),student_sso_private.library_loan_defaults(),
  student_sso_private.library_student_action(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function student_sso_private.library_student_action(uuid,uuid,text,jsonb) to technikh_sso_runtime;
revoke all on function public.has_library_access(uuid),public.library_issue_reservation(uuid,uuid,timestamptz),
  public.library_import_local(jsonb,boolean) from public,anon,authenticated,technikh_sso_runtime;
grant execute on function public.has_library_access(uuid),public.library_issue_reservation(uuid,uuid,timestamptz),
  public.library_import_local(jsonb,boolean) to authenticated;
grant execute on function public.library_isbn_key(text) to authenticated;
-- create or replace keeps the 008 grants on student_app_action (anon only); restate them in case.
revoke all on function public.student_app_action(text,text,text,jsonb) from public,authenticated,technikh_sso_runtime;
grant execute on function public.student_app_action(text,text,text,jsonb) to anon;
do $$ begin
  if exists(select 1 from pg_roles where rolname='service_role') then
    revoke all on function public.has_library_access(uuid),public.library_issue_reservation(uuid,uuid,timestamptz),
      public.library_import_local(jsonb,boolean),public.student_app_action(text,text,text,jsonb) from service_role;
  end if;
end $$;
notify pgrst,'reload schema';
