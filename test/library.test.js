// Library Tracker books, copies, loans and reservations (migration 013). PGlite, synthetic data only.
// Staff calls run as "authenticated" with a fake auth.uid(); student calls go through the SSO routes.
import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import request from 'supertest';
import {fixture,school,otherSchool,studentA,studentB,phone} from './fixtures.js';
const sql=name=>readFile(new URL(`../sql/${name}`,import.meta.url),'utf8');
const origin='https://htmlstudio.technikh.com';
const librarian='10000000-0000-4000-8000-000000000001',libraryAdmin='10000000-0000-4000-8000-000000000002',ledgerAdmin='10000000-0000-4000-8000-000000000003';
const teacher='10000000-0000-4000-8000-000000000004',accountant='10000000-0000-4000-8000-000000000005',inactive='10000000-0000-4000-8000-000000000006';
const otherLibrarian='10000000-0000-4000-8000-000000000007',noRow='10000000-0000-4000-8000-000000000008';
const studentC='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TABLES=['library_books','library_copies','library_loans','library_reservations'];
let f,db;

async function as(user,query,values=[]){
 await db.exec('set role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
 try{return (await db.query(query,values)).rows;}finally{await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");}
}
async function asRole(role,query,values=[]){await db.exec(`set role ${role}`);try{return (await db.query(query,values)).rows;}finally{await db.exec('reset role');}}
const counts=async()=>Object.fromEntries(await Promise.all(TABLES.map(async t=>[t,(await db.query(`select count(*)::int n from public.${t}`)).rows[0].n])));
const req=(method,path)=>request(f.app)[method](path).set('Origin',origin).set('X-Forwarded-Proto','https');
const cookie=r=>r.headers['set-cookie'][0].split(';')[0];
const login=admission=>req('post','/api/auth/login').send({admission,phone});
const get=(signed,path)=>req('get',path).set('Cookie',cookie(signed));
const post=(signed,path,body={})=>req('post',path).set('Cookie',cookie(signed)).set('X-CSRF-Token',signed.body.csrfToken).send(body);
const student=(id,action,payload={})=>asRole('technikh_sso_runtime','select student_sso_private.library_student_action($1,$2,$3,$4) r',[school,id,action,JSON.stringify(payload)]).then(r=>r[0].r);
// Superuser seed helpers (the migration owner), like Ledger data that already exists.
const book=async(title,isbn=null)=>(await db.query('insert into public.library_books(school_id,title,author,isbn) values($1,$2,$3,$4) returning id',[school,title,'Synthetic Author',isbn])).rows[0].id;
const copy=async(bookId,acc)=>(await db.query('insert into public.library_copies(school_id,book_id,accession_no) values($1,$2,$3) returning id',[school,bookId,acc])).rows[0].id;

before(async()=>{
 f=await fixture({LIBRARYTRACKER_RPC:'library_student_action'});db=f.db;
 await db.exec(`create schema auth;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
  create table public.app_access(user_id uuid,school_id uuid,app_name text,app_role text,is_active boolean,updated_at timestamptz default now());
  create function public.ledger_school_id() returns uuid language sql stable security definer as $$select '${school}'::uuid$$;
  insert into public.app_access(user_id,school_id,app_name,app_role,is_active) values
   ('${librarian}','${school}','library','librarian',true),('${libraryAdmin}','${school}','library','admin',true),
   ('${ledgerAdmin}','${school}','ledger','admin',true),('${teacher}','${school}','diary','teacher',true),
   ('${accountant}','${school}','ledger','accountant',true),('${inactive}','${school}','library','librarian',false),
   ('${otherLibrarian}','${otherSchool}','library','librarian',true);`);
 await db.query("insert into public.students(id,school_id,admission_number,name,phone,phone_e164) values($1,$2,'00125','Synthetic C',$3,$3)",[studentC,school,phone]);
 await db.exec(await sql('008_student_rpc_sessions.sql'));
 const migration=await sql('013_library_books_loans.sql');
 await db.exec(migration);await db.exec(migration); // safe to run twice
});
after(()=>f.close());
beforeEach(async()=>{await db.exec('delete from public.library_reservations;delete from public.library_loans;delete from public.library_copies;delete from public.library_books');});

test('librarians, library admins and Ledger admins manage all four tables',async()=>{
 for(const user of [librarian,libraryAdmin,ledgerAdmin]){
  const [{id:b}]=await as(user,"insert into public.library_books(school_id,title,isbn,tags) values($1,'Synthetic Atlas',$2,array['maps']) returning id",[school,`111-${user.slice(-1)}`]);
  const [{id:c}]=await as(user,"insert into public.library_copies(school_id,book_id,accession_no) values($1,$2,$3) returning id",[school,b,`ACC-${user.slice(-1)}`]);
  const [loan]=await as(user,'insert into public.library_loans(school_id,copy_id,student_id) values($1,$2,$3) returning *',[school,c,studentA]);
  assert.equal(loan.issued_by,user,'issued_by defaults to the signed-in librarian');
  await as(user,'update public.library_loans set returned_at=now() where id=$1',[loan.id]);
  const [{id:r}]=await as(user,'insert into public.library_reservations(school_id,book_id,student_id) values($1,$2,$3) returning id',[school,b,studentB]);
  await as(user,"update public.library_reservations set status='approved',decided_by=$2 where id=$1",[r,user]);
  for(const t of TABLES)assert.ok((await as(user,`select count(*)::int n from public.${t}`))[0].n>=1,`${user} reads ${t}`);
  await as(user,'delete from public.library_reservations where id=$1',[r]);
  assert.equal((await as(user,'select public.has_library_access() ok'))[0].ok,true);
 }
});

test('anon, signed-in users without a library role and the SSO runtime role get nothing',async()=>{
 const b=await book('Synthetic Hidden'),c=await copy(b,'H-1');
 await db.query('insert into public.library_loans(school_id,copy_id,student_id) values($1,$2,$3)',[school,c,studentA]);
 await db.query('insert into public.library_reservations(school_id,book_id,student_id) values($1,$2,$3)',[school,b,studentA]);
 for(const user of [teacher,accountant,inactive,otherLibrarian,noRow]){
  for(const t of TABLES)assert.equal((await as(user,`select count(*)::int n from public.${t}`))[0].n,0,`${user} sees no ${t}`);
  await assert.rejects(as(user,"insert into public.library_books(school_id,title) values($1,'Sneaky')",[school]),{code:'42501'});
  assert.equal((await as(user,"update public.library_books set title='Changed' returning id")).length,0);
  assert.equal((await as(user,'delete from public.library_loans returning id')).length,0);
  await assert.rejects(as(user,"select public.library_import_local('{}',false)"),{code:'42501'});
  await assert.rejects(as(user,'select public.library_issue_reservation($1,$2)',[b,c]),{code:'42501'});
 }
 // The authenticated role without a user id (no JWT subject) also sees nothing.
 for(const t of TABLES)assert.equal((await as('',`select count(*)::int n from public.${t}`))[0].n,0);
 for(const role of ['anon','technikh_sso_runtime']){
  for(const t of TABLES)await assert.rejects(asRole(role,`select 1 from public.${t}`),/permission denied/,`${role} ${t}`);
  await assert.rejects(asRole(role,"select public.library_import_local('{}',true)"),/permission denied/);
 }
 for(const role of ['anon','authenticated'])
  await assert.rejects(asRole(role,`select student_sso_private.library_student_action('${school}','${studentA}','my_loans','{}')`),/permission denied/);
 assert.equal((await db.query('select title from public.library_books')).rows[0].title,'Synthetic Hidden','nothing changed');
});

test('due date defaults to 14 days after issue; one open loan per copy; an archived copy cannot be issued',async()=>{
 const c=await copy(await book('Synthetic Loans'),'L-1');
 const [first]=await as(librarian,"insert into public.library_loans(school_id,copy_id,student_id,issued_at) values($1,$2,$3,'2026-12-01T10:00:00Z') returning due_at",[school,c,studentA]);
 assert.equal(new Date(first.due_at).toISOString(),'2026-12-15T10:00:00.000Z');
 const [now]=await as(librarian,'insert into public.library_loans(school_id,copy_id,student_id,returned_at) values($1,$2,$3,now()) returning issued_at,due_at',[school,await copy(await book('Synthetic Now'),'L-2'),studentB]);
 assert.equal(new Date(now.due_at)-new Date(now.issued_at),14*864e5);
 await assert.rejects(as(librarian,'insert into public.library_loans(school_id,copy_id,student_id) values($1,$2,$3)',[school,c,studentB]),{code:'23505'},'second open loan is refused');
 await as(librarian,'update public.library_loans set returned_at=now() where copy_id=$1',[c]);
 await as(librarian,'insert into public.library_loans(school_id,copy_id,student_id) values($1,$2,$3)',[school,c,studentB]);
 assert.equal((await db.query('select count(*)::int n from public.library_loans where copy_id=$1',[c])).rows[0].n,2,'after return the copy can go out again');
 const archived=await copy(await book('Synthetic Archived'),'L-3');await db.query("update public.library_copies set status='archived' where id=$1",[archived]);
 await assert.rejects(as(librarian,'insert into public.library_loans(school_id,copy_id,student_id) values($1,$2,$3)',[school,archived,studentA]),/archived/);
 await assert.rejects(as(librarian,"update public.library_copies set status='on_loan' where id=$1",[c]),{code:'23514'},'on loan is not a status');
});

test('issuing a reservation creates the loan and marks it issued; approving holds nothing',async()=>{
 const b=await book('Synthetic Reserve'),c1=await copy(b,'R-1'),c2=await copy(b,'R-2'),otherCopy=await copy(await book('Synthetic Other'),'R-3');
 const res=await student(studentA,'reserve',{book_id:b});assert.equal(res.status,'pending');
 await as(librarian,"update public.library_reservations set status='approved' where id=$1",[res.id]);
 assert.equal((await student(studentB,'catalog')).find(x=>x.id===b).available,2,'approval does not hold a copy');
 await assert.rejects(as(librarian,'select public.library_issue_reservation($1,$2)',[res.id,otherCopy]),/copy of the reserved book/);
 await as(librarian,'insert into public.library_loans(school_id,copy_id,student_id) values($1,$2,$3)',[school,c1,studentB]);
 await assert.rejects(as(librarian,'select public.library_issue_reservation($1,$2)',[res.id,c1]),/not available/);
 const [{r:loan}]=await as(librarian,'select public.library_issue_reservation($1,$2) r',[res.id,c2]);
 assert.equal(loan.student_id,studentA);assert.equal(loan.copy_id,c2);assert.equal(loan.issued_by,librarian);
 assert.equal(new Date(loan.due_at)-new Date(loan.issued_at),14*864e5);
 const [row]=(await db.query('select status,loan_id,decided_by from public.library_reservations where id=$1',[res.id])).rows;
 assert.deepEqual(row,{status:'issued',loan_id:loan.id,decided_by:librarian});
 await assert.rejects(as(librarian,'select public.library_issue_reservation($1,$2)',[res.id,c2]),/cannot be issued/);
 const mine=await student(studentA,'my_loans');assert.equal(mine.length,1);assert.equal(mine[0].accession_no,'R-2');assert.equal(mine[0].overdue,false);
 assert.equal((await student(studentA,'catalog')).find(x=>x.id===b).available,0);
});

test('student functions: own loans and reservations only, no duplicate open reservation, cancel only own pending',async()=>{
 const b=await book('Synthetic Shared'),c=await copy(b,'S-1'),old=await copy(b,'S-2');
 await db.query("insert into public.library_loans(school_id,copy_id,student_id,issued_at,returned_at) values($1,$2,$3,now()-interval '30 days',now()-interval '20 days'),($1,$4,$3,now()-interval '20 days',null)",[school,old,studentA,c]);
 await db.query("update public.library_loans set due_at=now()-interval '6 days' where copy_id=$1",[c]);
 const loans=await student(studentA,'my_loans');
 assert.deepEqual(loans.map(l=>[l.accession_no,l.returned_at===null,l.overdue]),[['S-1',true,true],['S-2',false,false]],'open first, then history');
 assert.deepEqual(await student(studentB,'my_loans'),[]);
 const catalog=await student(studentB,'catalog');assert.equal(JSON.stringify(catalog).includes(studentA),false,'catalog never says who has a copy');
 assert.deepEqual([catalog[0].copies,catalog[0].available],[2,1]);
 const a=await student(studentA,'reserve',{book_id:b});
 await assert.rejects(student(studentA,'reserve',{book_id:b}),/already have an open reservation/);
 const bRes=await student(studentB,'reserve',{book_id:b});
 for(const bad of [{},{book_id:'nope'},{book_id:'99999999-9999-4999-8999-999999999999'}])await assert.rejects(student(studentA,'reserve',bad),/Book not found/);
 assert.deepEqual((await student(studentA,'my_reservations')).map(r=>r.id),[a.id]);
 await assert.rejects(student(studentA,'cancel_reservation',{reservation_id:bRes.id}),/can no longer be cancelled/,'not B\'s');
 await as(librarian,"update public.library_reservations set status='approved' where id=$1",[a.id]);
 await assert.rejects(student(studentA,'cancel_reservation',{reservation_id:a.id}),/can no longer be cancelled/,'approved is not pending');
 assert.equal((await student(studentB,'cancel_reservation',{reservation_id:bRes.id})).status,'cancelled');
 assert.equal((await student(studentB,'reserve',{book_id:b})).status,'pending','a cancelled one does not block a new one');
 // A book of another school is not found.
 const foreign=(await db.query("insert into public.library_books(school_id,title) values($1,'Synthetic Foreign') returning id",[otherSchool])).rows[0].id;
 await assert.rejects(student(studentA,'reserve',{book_id:foreign}),/Book not found/);
 // At most 10 open reservations.
 await db.exec('delete from public.library_reservations');
 for(let i=0;i<10;i++)await student(studentC,'reserve',{book_id:await book(`Synthetic Many ${i}`)});
 await assert.rejects(student(studentC,'reserve',{book_id:b}),/10 open reservations/);
 await db.query("update public.students set status='inactive' where id=$1",[studentC]);
 await assert.rejects(student(studentC,'my_loans'),{code:'42501'},'inactive students are refused');
 await db.query("update public.students set status='active' where id=$1",[studentC]);
 await assert.rejects(student(studentA,'drop_everything'),/Unknown library action/);
});

test('routes: session student only, CSRF on changes, the same refusal for another student\'s reservation',async()=>{
 const b=await book('Synthetic Route'),c=await copy(b,'RT-1');
 await db.query('insert into public.library_loans(school_id,copy_id,student_id) values($1,$2,$3)',[school,c,studentB]);
 const a=await login('00123'),bee=await login('00124');assert.equal(a.status,200);assert.equal(bee.status,200);
 assert.deepEqual((await get(a,'/api/library/my-loans')).body,{data:[]},'A does not see B\'s loan');
 const bLoans=(await get(bee,'/api/library/my-loans')).body.data;assert.equal(bLoans.length,1);assert.equal(bLoans[0].title,'Synthetic Route');
 assert.equal((await get(a,'/api/library/catalog')).body.data[0].available,0);
 // studentId in the body is ignored: the reservation is A's.
 const made=await post(a,'/api/library/reservations',{bookId:b,studentId:studentB,student_id:studentB});
 assert.equal(made.status,201);assert.equal(made.body.data.status,'pending');
 assert.equal((await db.query('select student_id from public.library_reservations where id=$1',[made.body.data.id])).rows[0].student_id,studentA);
 assert.deepEqual((await get(bee,'/api/library/my-reservations')).body,{data:[]});
 assert.deepEqual((await get(a,'/api/library/my-reservations')).body.data.map(r=>[r.id,r.title,r.status]),[[made.body.data.id,'Synthetic Route','pending']]);
 const again=await post(a,'/api/library/reservations',{bookId:b});assert.equal(again.status,400);assert.equal(again.body.error.code,'LIBRARY_RULE');
 assert.match(again.body.error.message,/already have an open reservation/);
 for(const bookId of [undefined,'x','99999999-9999-4999-8999-999999999999']){const r=await post(a,'/api/library/reservations',{bookId});assert.equal(r.status,400);assert.equal(r.body.error.message,'Book not found.');}
 const theirs=await post(bee,`/api/library/reservations/${made.body.data.id}/cancel`),missing=await post(a,'/api/library/reservations/99999999-9999-4999-8999-999999999999/cancel'),junk=await post(a,'/api/library/reservations/nope/cancel');
 for(const r of [theirs,missing,junk]){assert.equal(r.status,400);assert.equal(r.body.error.message,'Reservation not found or it can no longer be cancelled.');}
 assert.equal((await db.query('select status from public.library_reservations where id=$1',[made.body.data.id])).rows[0].status,'pending','B could not cancel it');
 // CSRF, sign-in and origin.
 assert.equal((await req('post',`/api/library/reservations/${made.body.data.id}/cancel`).set('Cookie',cookie(a)).send({})).status,403);
 assert.equal((await req('post','/api/library/reservations').set('Cookie',cookie(a)).send({bookId:b})).status,403);
 for(const path of ['/api/library/my-loans','/api/library/my-reservations','/api/library/catalog'])assert.equal((await req('get',path)).status,401);
 const fromLibrary=await request(f.app).get('/api/library/my-loans').set('Origin','https://library.technikh.com').set('X-Forwarded-Proto','https').set('Cookie',cookie(a));
 assert.equal(fromLibrary.status,200);assert.equal(fromLibrary.headers['access-control-allow-origin'],'https://library.technikh.com','library.technikh.com is a default origin');
 assert.equal((await request(f.app).get('/api/library/my-loans').set('Origin','https://evil.example').set('X-Forwarded-Proto','https').set('Cookie',cookie(a))).status,403);
 const cancelled=await post(a,`/api/library/reservations/${made.body.data.id}/cancel`);assert.equal(cancelled.status,200);assert.equal(cancelled.body.data.status,'cancelled');
 // The generic app action endpoint reaches the same function with the same rules.
 const generic=await post(a,'/api/apps/librarytracker/action',{action:'my_reservations'});assert.equal(generic.status,200);assert.equal(generic.body.data[0].status,'cancelled');
 assert.equal((await post(a,'/api/apps/librarytracker/action',{action:'drop'})).status,400);
});

// The browser's localStorage, already shaped by the Library Tracker (see the 013 header). Made-up data.
const payload=()=>({
 books:[
  {id:'b_1',title:'Synthetic Physics',author:'A. Writer',isbn:'978-0-00-000001-1',tags:['science'],status:'available'},
  {id:'b_2',title:'Synthetic Physics (copy 2)',isbn:'9780000000011',status:'borrowed'},           // same ISBN as b_1 -> second copy
  {id:'b_3',title:'Synthetic Poems',tags:'poetry;verse',status:'archived',accessionNo:'ACC-0003'},
  {id:'b_4',title:'Synthetic Chemistry',isbn:'978-1-11-111111-1'},                                 // same ISBN as a book already in the database
  {id:'',title:'No id'},{id:'b_5',title:'  '},
 ],
 students:[{id:'s_a',admissionNumber:'00123'},{id:'s_ghost',admissionNumber:'TEST-404'}],
 loans:[
  {id:'tx_1',bookId:'b_1',studentId:'s_a',issuedAt:'2026-11-01T09:00:00Z',dueAt:'2026-11-15T09:00:00Z',returnedAt:'2026-11-10T09:00:00Z'},
  {id:'tx_2',bookId:'b_2',studentId:'00124',issuedAt:'2026-12-10T09:00:00Z',dueAt:null,returnedAt:null},  // local id = admission number
  {id:'tx_3',bookId:'b_3',studentId:'s_a',issuedAt:'2026-10-01T09:00:00Z',returnedAt:'2026-10-05T09:00:00Z'}, // archived copy, old loan
  {id:'tx_4',bookId:'b_1',studentId:'s_ghost',issuedAt:'2026-12-01T09:00:00Z'},
  {id:'tx_5',bookId:'b_1',studentId:'TEST-999',issuedAt:'2026-12-02T09:00:00Z'},
  {id:'tx_6',bookId:'b_missing',studentId:'s_a',issuedAt:'2026-12-03T09:00:00Z'},
 ],
 reservations:[
  {id:'res_1',bookId:'b_2',studentId:'s_a',status:'pending',createdAt:'2026-12-11T09:00:00Z'},
  {id:'res_2',bookId:'b_1',studentId:'s_ghost',status:'pending'},
  {id:'res_3',bookId:'b_3',studentId:'00124',status:'bogus'},
 ],
});
const importAs=async(body,dry,user=librarian)=>(await as(user,'select public.library_import_local($1,$2) r',[JSON.stringify(body),dry]))[0].r;

test('import: dry run changes nothing, real run imports, the second run is all duplicates; ISBN merge; unmatched students listed and skipped',async()=>{
 const existing=await book('Synthetic Chemistry (already here)','9781111111111');
 const before=await counts();
 const dry=await importAs(payload(),true);
 assert.deepEqual(await counts(),before,'dry run changes nothing');
 const expected={books_new:2,books_duplicate:0,books_merged_isbn:2,copies_new:4,copies_duplicate:0,copies_conflict:0,
  loans_new:3,loans_duplicate:0,loans_unmatched_student:2,loans_unmatched_book:1,loans_conflict:0,
  reservations_new:1,reservations_duplicate:0,reservations_unmatched_student:1,reservations_unmatched_book:0,reservations_conflict:0,skipped_invalid:3};
 const pick=r=>Object.fromEntries(Object.keys(expected).map(k=>[k,r[k]]));
 assert.deepEqual(pick(dry),expected);assert.equal(dry.dry_run,true);
 assert.deepEqual(dry.unmatched_students.sort(),['TEST-999','s_ghost']);
 const real=await importAs(payload(),false);
 assert.deepEqual(pick(real),expected,'the real run counts the same as the dry run');assert.equal(real.dry_run,false);
 assert.deepEqual(real.unmatched_students.sort(),['TEST-999','s_ghost']);
 assert.deepEqual(await counts(),{library_books:before.library_books+2,library_copies:4,library_loans:3,library_reservations:1});
 // ISBN merge: b_1 and b_2 are two copies of one book; b_4 became a copy of the book that was already there.
 const copies=(await db.query('select c.legacy_id,c.accession_no,c.status,b.legacy_id book,b.id book_id,b.tags from public.library_copies c join public.library_books b on b.id=c.book_id order by c.legacy_id')).rows;
 assert.deepEqual(copies.map(c=>[c.legacy_id,c.accession_no,c.status,c.book]),[['b_1','b_1','available','b_1'],['b_2','b_2','available','b_1'],['b_3','ACC-0003','archived','b_3'],['b_4','b_4','available',null]]);
 assert.equal(copies[3].book_id,existing);assert.deepEqual(copies[2].tags,['poetry','verse']);
 // Loans: unmatched students skipped; the open one got the 14-day default; the admission-number id matched.
 const loans=(await db.query('select l.legacy_id,s.admission_number,l.returned_at is null open,l.due_at-l.issued_at span from public.library_loans l join public.students s on s.id=l.student_id order by 1')).rows;
 assert.deepEqual(loans.map(l=>[l.legacy_id,l.admission_number,l.open]),[['tx_1','00123',false],['tx_2','00124',true],['tx_3','00123',false]]);
 assert.equal((await db.query("select due_at-issued_at=interval '14 days' ok from public.library_loans where legacy_id='tx_2'")).rows[0].ok,true);
 assert.equal((await db.query("select count(*)::int n from public.library_loans where legacy_id in ('tx_4','tx_5','tx_6')")).rows[0].n,0);
 assert.equal((await db.query("select issued_by from public.library_loans where legacy_id='tx_1'")).rows[0].issued_by,null,'unknown issuer stays empty');
 // Again: nothing new.
 const second=await importAs(payload(),false),after=await counts();
 assert.deepEqual({books_new:second.books_new,copies_new:second.copies_new,loans_new:second.loans_new,reservations_new:second.reservations_new},{books_new:0,copies_new:0,loans_new:0,reservations_new:0});
 assert.deepEqual([second.books_duplicate,second.copies_duplicate,second.loans_duplicate,second.reservations_duplicate],[4,4,3,1]);
 assert.deepEqual(after,{library_books:before.library_books+2,library_copies:4,library_loans:3,library_reservations:1});
 // Imported data is live data: the student sees it.
 assert.deepEqual((await student(studentB,'my_loans')).map(l=>l.title),['Synthetic Physics']);
 assert.deepEqual((await student(studentA,'my_reservations')).map(r=>[r.title,r.status]),[['Synthetic Physics','pending']]);
});

test('import: one transaction, conflicts are counted, bad input refused, librarians only',async()=>{
 const c=await copy(await book('Synthetic Taken'),'b_1');                       // accession clash with a local id
 const r=await importAs({books:[{id:'b_1',title:'Clash'},{id:'b_9',title:'Synthetic Nine'}],
  loans:[{id:'t1',bookId:'b_9',studentId:'00123',issuedAt:'2026-12-01T00:00:00Z'},{id:'t2',bookId:'b_9',studentId:'00124',issuedAt:'2026-12-02T00:00:00Z'},
         {id:'t3',bookId:'b_9',studentId:'00124',issuedAt:'not a date'}]},false);
 assert.deepEqual([r.copies_conflict,r.copies_new,r.loans_new,r.loans_conflict,r.skipped_invalid],[1,1,1,1,1],'second open loan on one copy is a conflict, not an error');
 assert.equal((await db.query("select count(*)::int n from public.library_copies where id=$1 and legacy_id is null",[c])).rows[0].n,1,'existing copy untouched');
 for(const bad of [[],'"text"',{books:{}},{loans:'x'}])await assert.rejects(importAs(bad,true),/JSON object|must be a list/);
 for(const user of [ledgerAdmin,libraryAdmin])assert.equal((await importAs({},true,user)).books_new,0);
 await assert.rejects(importAs({},true,teacher),{code:'42501'});
 // A failure part-way leaves nothing behind (one statement = one transaction).
 const before=await counts();
 await db.exec(`create function pg_temp.boom() returns trigger language plpgsql as $$begin if new.legacy_id='boom' then raise exception 'boom';end if;return new;end$$;
  create trigger boom before insert on public.library_loans for each row execute function pg_temp.boom()`);
 try{await assert.rejects(importAs({books:[{id:'z1',title:'Synthetic Z'}],loans:[{id:'boom',bookId:'z1',studentId:'00123'}]},false),/boom/);}
 finally{await db.exec('drop trigger boom on public.library_loans');}
 assert.deepEqual(await counts(),before);
});
