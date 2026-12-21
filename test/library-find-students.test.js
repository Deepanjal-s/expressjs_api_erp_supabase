// Librarians look up students for a loan (migration 014). PGlite, synthetic data only.
// Staff calls run as "authenticated" with a fake auth.uid(), like test/library.test.js.
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fixture,school,otherSchool,studentA,studentB,phone} from './fixtures.js';
const sql=name=>readFile(new URL(`../sql/${name}`,import.meta.url),'utf8');
const librarian='10000000-0000-4000-8000-000000000001',libraryAdmin='10000000-0000-4000-8000-000000000002',ledgerAdmin='10000000-0000-4000-8000-000000000003';
const teacher='10000000-0000-4000-8000-000000000004',accountant='10000000-0000-4000-8000-000000000005',inactive='10000000-0000-4000-8000-000000000006';
const otherLibrarian='10000000-0000-4000-8000-000000000007',noRow='10000000-0000-4000-8000-000000000008';
const COLUMNS=['id','admission_number','name','class','section','roll_number'];
let f,db;

async function as(user,query,values=[]){
 await db.exec('set role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
 try{return (await db.query(query,values)).rows;}finally{await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");}
}
async function asRole(role,query,values=[]){await db.exec(`set role ${role}`);try{return (await db.query(query,values)).rows;}finally{await db.exec('reset role');}}
const find=(user,q,limit)=>as(user,limit===undefined?'select * from public.library_find_students($1)':'select * from public.library_find_students($1,$2)',limit===undefined?[q]:[q,limit]);

before(async()=>{
 f=await fixture();db=f.db;
 await db.exec(`create schema auth;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
  create table public.app_access(user_id uuid,school_id uuid,app_name text,app_role text,is_active boolean,updated_at timestamptz default now());
  create function public.ledger_school_id() returns uuid language sql stable security definer as $$select '${school}'::uuid$$;
  alter table public.students add column class text,add column section text,add column roll_number text,add column father_name text;
  -- Stands in for the Ledger's students policy, which admits Ledger and Diary members but not library-only users.
  grant select on public.students to authenticated;create policy ledger_members_only on public.students for select to authenticated using (false);
  insert into public.app_access(user_id,school_id,app_name,app_role,is_active) values
   ('${librarian}','${school}','library','librarian',true),('${libraryAdmin}','${school}','library','admin',true),
   ('${ledgerAdmin}','${school}','ledger','admin',true),('${teacher}','${school}','diary','teacher',true),
   ('${accountant}','${school}','ledger','accountant',true),('${inactive}','${school}','library','librarian',false),
   ('${otherLibrarian}','${otherSchool}','library','librarian',true);`);
 await db.query("update public.students set class='8',section='A',roll_number='1',father_name='Synthetic Parent' where id=$1",[studentA]);
 await db.query("update public.students set class='8',section='B',roll_number='2',father_name='Synthetic Parent' where id=$1",[studentB]);
 // 60 more active students (to test the cap), one inactive, one in another school with a matching name.
 const values=[];for(let i=0;i<60;i++)values.push(`(gen_random_uuid(),'${school}','B${String(i).padStart(3,'0')}','Synthetic Bulk ${String(i).padStart(2,'0')}','${phone}','7','C','${i}')`);
 await db.exec(`insert into public.students(id,school_id,admission_number,name,phone,class,section,roll_number) values ${values.join(',')};
  insert into public.students(id,school_id,admission_number,name,phone,status) values
   (gen_random_uuid(),'${school}','00199','Synthetic Left','${phone}','inactive'),
   (gen_random_uuid(),'${otherSchool}','X0123','Synthetic A Foreign','${phone}','active');`);
 await db.exec(await sql('008_student_rpc_sessions.sql'));
 await db.exec(await sql('013_library_books_loans.sql'));
 const migration=await sql('014_library_find_students.sql');
 await db.exec(migration);await db.exec(migration); // safe to run twice
});
after(()=>f.close());

test('a library-only librarian finds students of their own school by name or admission number',async()=>{
 assert.equal((await as(librarian,'select count(*)::int n from public.students'))[0].n,0,'students table itself stays hidden (Ledger RLS)');
 const byName=await find(librarian,'synthetic a');
 assert.deepEqual(byName.map(r=>r.admission_number),['00123'],'case-insensitive name match, own school only');
 assert.deepEqual(byName[0],{id:studentA,admission_number:'00123',name:'Synthetic A',class:'8',section:'A',roll_number:'1'});
 assert.deepEqual((await find(librarian,' 0012 ')).map(r=>r.admission_number),['00123','00124'],'admission prefix, trimmed, ordered by name');
 assert.deepEqual((await find(librarian,'b00')).map(r=>r.admission_number).slice(0,2),['B000','B001'],'admission match is case-insensitive');
 assert.deepEqual(await find(librarian,'%_'),[],'LIKE wildcards are plain text');
 for(const user of [libraryAdmin,ledgerAdmin])assert.deepEqual((await find(user,'00124')).map(r=>r.id),[studentB],`${user} can search`);
});

test('returns only the allowed columns, never phone, parent or other data',async()=>{
 const rows=await find(librarian,'Synthetic');
 assert.ok(rows.length>0);
 for(const r of rows)assert.deepEqual(Object.keys(r),COLUMNS);
 const text=JSON.stringify(rows);
 for(const secret of [phone,'Synthetic Parent','inactive',school])assert.equal(text.includes(secret),false,`no ${secret}`);
});

test('never another school\'s students and never inactive ones',async()=>{
 for(const q of ['Foreign','X0123','Synthetic Left','00199'])assert.deepEqual(await find(librarian,q),[],q);
 // A librarian of the other school does not get in through this school's ledger_school_id().
 await assert.rejects(find(otherLibrarian,'Synthetic'),{code:'42501'});
});

test('anon, the SSO runtime and signed-in users without library access get 42501',async()=>{
 for(const user of [teacher,accountant,inactive,otherLibrarian,noRow,''])await assert.rejects(find(user,'Synthetic'),{code:'42501'},`user ${user||'(no subject)'}`);
 for(const role of ['anon','technikh_sso_runtime'])
  await assert.rejects(asRole(role,"select * from public.library_find_students('Synthetic')"),{code:'42501'},role);
 const grants=(await db.query("select grantee from information_schema.routine_privileges where routine_name='library_find_students' and privilege_type='EXECUTE' order by grantee")).rows.map(r=>r.grantee);
 assert.equal(grants.includes('authenticated'),true);
 for(const role of ['PUBLIC','anon','technikh_sso_runtime'])assert.equal(grants.includes(role),false,role);
});

test('limit defaults to 20, is capped at 50 and at least 1',async()=>{
 assert.equal((await find(librarian,'Bulk')).length,20);
 assert.equal((await find(librarian,'Bulk',1000)).length,50);
 assert.equal((await find(librarian,'Bulk',5)).length,5);
 assert.equal((await find(librarian,'Bulk',0)).length,1);
 assert.equal((await find(librarian,'Bulk',null)).length,20);
});

test('at least 2 characters, except an empty query from an admin',async()=>{
 for(const q of ['a',' a ','',null,'  '])await assert.rejects(find(librarian,q),{code:'22023'},`librarian ${JSON.stringify(q)}`);
 for(const user of [libraryAdmin,ledgerAdmin]){
  await assert.rejects(find(user,'a'),{code:'22023'},'one character is too short even for an admin');
  const all=await find(user,'',50);assert.equal(all.length,50);
  assert.equal((await find(user,null)).length,20,'null counts as empty');
  assert.equal(all.some(r=>r.admission_number==='00199'||r.admission_number==='X0123'),false);
 }
});
