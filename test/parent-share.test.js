// LevelUp parent share links (migration 011 + POST /api/shared/levelup/report).
// Two synthetic schools on two synthetic projects, both with LevelUp. Every failure must give the same "Link not valid".
import {test} from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import {pgcrypto} from '@electric-sql/pglite/contrib/pgcrypto';
import {env} from './fixtures.js';
import {readConfig} from '../dist/config.js';
import {createStore} from '../dist/store.js';
import {createSchoolRegistry} from '../dist/schools.js';
import {createPinResolver} from '../dist/pin.js';
import {createApp} from '../dist/app.js';

const origin='https://levelup.technikh.com',teacher='cccccccc-cccc-4ccc-8ccc-cccccccccccc',stranger='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const alpha={key:'alpha.supabase.co',url:'https://alpha.supabase.co',schoolId:'a1a1a1a1-1111-4111-8111-111111111111',pin:'1111',
  a:{id:'a2a2a2a2-aaaa-4aaa-8aaa-aaaaaaaaaaaa',admission:'00123',name:'Synthetic Alpha A',roll:'12'},
  b:{id:'a3a3a3a3-aaaa-4aaa-8aaa-aaaaaaaaaaaa',admission:'00124',name:'Synthetic Alpha B',roll:'13'}};
const beta={key:'beta.supabase.co',url:'https://beta.supabase.co',schoolId:'b1b1b1b1-2222-4222-8222-222222222222',pin:'2222',
  a:{id:'b2b2b2b2-bbbb-4bbb-8bbb-bbbbbbbbbbbb',admission:'00123',name:'Synthetic Beta A',roll:'12'},
  b:{id:'b3b3b3b3-bbbb-4bbb-8bbb-bbbbbbbbbbbb',admission:'00124',name:'Synthetic Beta B',roll:'13'}};
const phone='+12079460018',NOT_VALID={error:{code:'LINK_NOT_VALID',message:'Link not valid'}};
const sql=name=>readFile(new URL(`../sql/${name}`,import.meta.url),'utf8');
const sha=value=>createHash('sha256').update(value).digest('hex');

async function schoolDb(school){
 const db=new PGlite({extensions:{pgcrypto}});
 await db.exec(`create role anon;create role authenticated;
  create table public.schools(id uuid primary key);
  create table public.students(id uuid not null unique,school_id uuid not null references public.schools(id),admission_number text primary key,name text not null,phone text,status text not null default 'active',unique(school_id,admission_number));
  alter table public.students enable row level security;revoke all on public.students from public,anon,authenticated;
  create function public.choice_student_identity(text,text) returns jsonb language sql as $$select '{}'::jsonb$$;`);
 await db.query('insert into public.schools values($1)',[school.schoolId]);
 for(const s of [school.a,school.b])await db.query('insert into public.students(id,school_id,admission_number,name,phone) values($1,$2,$3,$4,$5)',[s.id,school.schoolId,s.admission,s.name,phone]);
 for(const name of ['001_sessions.sql','002_student_identity.sql','003_slide_studio_uuid_cloud.sql'])await db.exec(await sql(name));
 await db.exec(`create schema auth;create table auth.users(id uuid primary key,raw_app_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
  insert into auth.users(id) values('${teacher}'),('${stranger}');
  create table public.users(id uuid primary key,school_id uuid not null references public.schools(id));
  insert into public.users values('${teacher}','${school.schoolId}'),('${stranger}','${school.schoolId}');
  create table public.student_section_enrollments(school_id uuid,student_id uuid,academic_year text,class text,section text,roll_number text,status text);
  create function public.section_roll_key(roll text) returns text language sql immutable as $$select coalesce(nullif(ltrim(trim(roll),'0'),''),'0')$$;
  insert into public.student_section_enrollments values
   ('${school.schoolId}','${school.a.id}','2026-27','8','A','${school.a.roll}','active'),
   ('${school.schoolId}','${school.b.id}','2026-27','8','A','${school.b.roll}','active');`);
 await db.exec(await sql('005_levelup_quiz.sql'));
 await db.exec(await sql('006_levelup_omr.sql'));
 const migration=await sql('011_levelup_parent_share.sql');
 await db.exec(migration);await db.exec(migration); // safe to run twice
 await db.query("insert into public.profiles(id,email) values($1,'t@example.test'),($2,'s@example.test')",[teacher,stranger]);
 const q=async(text,tag)=>(await db.query(`insert into public.question_bank(teacher_id,type,syllabus_tag,question_text,option_a,option_b,option_c,option_d,correct_option)
   values($1,'MCQ',$2,$3,'Opt A','Opt B','Opt C','Opt D','A') returning id`,[teacher,tag,text])).rows[0].id;
 const questions=[await q(`${school.key} paper 1?`,'Maths'),await q(`${school.key} paper 2?`,'Biology'),await q(`${school.key} paper 3?`,'Biology')];
 const quiz=(await db.query(`insert into public.quizzes(teacher_id,title,question_count,duration_minutes,access_code)
   values($1,$2,3,15,$3) returning id`,[teacher,`Synthetic paper quiz ${school.key}`,school.pin==='1111'?'PSA1':'PSB1'])).rows[0].id;
 for(const id of questions)await db.query('insert into public.quiz_questions(quiz_id,question_bank_id) values($1,$2)',[quiz,id]);
 const as=async(user,query,params=[])=>{await db.exec('set role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
  try{return (await db.query(query,params)).rows;}finally{await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");}};
 const assignment=(await as(teacher,'select (public.assign_omr_quiz($1,$2,$3,$4)).id',[quiz,'2026-27','8','A']))[0].id;
 const map=Object.fromEntries(questions.map((id,i)=>[`q${i+1}`,{question_id:id}]));
 await as(teacher,'select public.save_quiz_omr_layout($1,$2)',[quiz,JSON.stringify({template_name:'synthetic',roll_digits:4,question_fields:{default:map},
  answer_key:{default:Object.fromEntries(questions.map(id=>[id,{correct_options:['A'],selection_mode:'all'}]))}})]);
 await as(teacher,'select public.import_omr_batch_v2($1,$2,$3,$4)',[school.pin==='1111'?'11110000-1111-4111-8111-111111111111':'22220000-2222-4222-8222-222222222222',quiz,assignment,JSON.stringify([
  {roll_number:`00${school.a.roll}`,answers:{q1:'A',q2:'B',q3:''}},{roll_number:`00${school.b.roll}`,answers:{q1:'A',q2:'A',q3:'A'}}])]);
 const resultOf=async student=>(await db.query('select id from public.student_results where student_id=$1 and quiz_id=$2',[student,quiz])).rows[0].id;
 const share=async(result,user=teacher)=>(await as(user,'select public.create_report_share($1) as r',[result]))[0].r;
 const revoke=async(result,user=teacher)=>(await as(user,'select public.revoke_report_shares($1) as r',[result]))[0].r;
 return {db,quiz,questions,as,share,revoke,results:{a:await resultOf(school.a.id),b:await resultOf(school.b.id)}};
}

async function schoolsFile(schools){
 const dir=await mkdtemp(join(tmpdir(),'sso-parent-share-')),path=join(dir,'schools.json');
 await writeFile(path,JSON.stringify({schools}));return path;
}
const entry=(school,name)=>({name,supabaseUrl:school.url,schoolId:school.schoolId,phoneCountry:'US',databaseUrl:`postgresql://runtime:not-a-real-password@${school.key}:5432/postgres`});
function pinFetch(){
 const records={[alpha.pin]:alpha.url,[beta.pin]:beta.url};
 return async(_url,init)=>{const {pin}=JSON.parse(init.body);const url=records[pin];
  return Response.json(url?{success:true,name:'School',config:{url,anonKey:'sb_publishable_synthetic'}}:{success:false});};
}
async function setup(t){
 const central=new PGlite();await central.exec('create role anon;create role authenticated;');await central.exec(await sql('001_sessions.sql'));
 const dbs={[alpha.key]:await schoolDb(alpha),[beta.key]:await schoolDb(beta)};
 const config=readConfig({...env,ALLOWED_ORIGINS:origin,SCHOOLS_FILE:await schoolsFile([entry(alpha,'Alpha School'),entry(beta,'Beta School')]),SESSION_DATABASE_URL:'postgresql://central:not-a-real-password@central:5432/postgres',SUPABASE_URL:'',SCHOOL_ID:'',DATABASE_URL:'',PHONE_DEFAULT_COUNTRY:''});
 const registry=createSchoolRegistry({config,poolFor:school=>dbs[school.key].db});
 const app=createApp({config,store:createStore(central),schools:registry,pins:createPinResolver({config,registry,fetcher:pinFetch()})});
 t.after(async()=>{for(const db of [central,...Object.values(dbs).map(d=>d.db)])await db.close();});
 let ip=1;
 // Each call comes from a new IP unless one is given, so the wrong-try limit only shows up where a test wants it.
 const read=(body,{from=`203.0.113.${ip++}`,path='/api/shared/levelup/report'}={})=>request(app).post(path).set('Origin',origin).set('X-Forwarded-Proto','https').set('X-Forwarded-For',from).send(body);
 return {app,central,alpha:dbs[alpha.key],beta:dbs[beta.key],read};
}

test('a teacher shares one result: the parent sees that report and nothing private',async t=>{
 const f=await setup(t);
 const made=await f.alpha.share(f.alpha.results.a);
 assert.match(made.token,/^[A-Za-z0-9_-]{43}$/,'32 random bytes in base64url');
 const days=(Date.parse(made.expires_at)-Date.now())/86400000;assert.ok(days>89.9&&days<=90,'valid for 90 days');
 const r=await f.read({pin:alpha.pin,token:made.token});
 assert.equal(r.status,200);assert.equal(r.headers['cache-control'],'no-store');
 const d=r.body.data;
 assert.equal(d.title,'Synthetic paper quiz alpha.supabase.co');
 assert.equal(d.result.student_name,alpha.a.name);
 assert.deepEqual([d.result.source,d.result.score,d.result.max_score,d.result.total_questions],['omr',2,9,3]);
 assert.deepEqual(d.result.response_snapshot.map(x=>x.omr_outcome),['correct','wrong','skipped']);
 assert.deepEqual(Object.keys(d.result.response_snapshot[0]).sort(),['marks_assigned','omr_correct_options','omr_outcome','question_bank_id','question_order','question_text','question_type','student_answer']);
 assert.deepEqual(d.layout,{points_correct:3,points_wrong:-1,points_skipped:0});
 assert.deepEqual(d.sections,[{academic_year:'2026-27',class:'8',section:'A'}]);
 assert.deepEqual(d.questions.map(q=>q.id).sort(),[...f.alpha.questions].sort());
 assert.ok(d.questions.every(q=>q.correct_option==='A'),'answer key included');
 assert.ok(d.expires_at);
 const text=JSON.stringify(r.body);
 for(const secret of [alpha.a.admission,phone,'9460018',teacher,f.alpha.results.a,f.alpha.quiz,alpha.b.name,alpha.b.id,alpha.a.id,'printed_option','attachments','admission'])
  assert.equal(text.includes(secret),false,`response must not contain ${secret}`);
});

test('the database keeps only the sha256 of the token',async t=>{
 const f=await setup(t);
 const made=await f.alpha.share(f.alpha.results.a);
 const {rows}=await f.alpha.db.query('select * from student_sso_private.levelup_report_shares');
 assert.equal(rows.length,1);assert.equal(rows[0].token_hash,sha(made.token));assert.equal(rows[0].created_by,teacher);
 assert.equal(JSON.stringify(rows).includes(made.token),false,'the token itself is stored nowhere');
 const all=(await f.alpha.db.query("select string_agg(t::text,'|') as dump from student_sso_private.levelup_report_shares t")).rows[0].dump;
 assert.equal(all.includes(made.token),false);
});

test('wrong, malformed, truncated, expired and revoked tokens all give the same "Link not valid"',async t=>{
 const f=await setup(t);
 const made=await f.alpha.share(f.alpha.results.a);
 const bodies=[
  {pin:alpha.pin,token:'A'.repeat(43)},
  {pin:alpha.pin,token:made.token.slice(0,42)},
  {pin:alpha.pin,token:made.token+'A'},
  {pin:alpha.pin,token:made.token.slice(0,40)+'!!!'},
  {pin:alpha.pin,token:''},{pin:alpha.pin},{pin:alpha.pin,token:12345},{pin:alpha.pin,token:[made.token]},
  {pin:alpha.pin,token:sha(made.token)},
  {token:made.token},{pin:'',token:made.token},{pin:'9999',token:made.token},{pin:'x'.repeat(100),token:made.token},
 ];
 for(const body of bodies){const r=await f.read(body);assert.equal(r.status,404,JSON.stringify(body));assert.deepEqual(r.body,NOT_VALID);}
 assert.equal((await f.read({pin:alpha.pin,token:made.token})).status,200,'the real link still works');
 await f.alpha.db.query("update student_sso_private.levelup_report_shares set expires_at=now()-interval '1 second'");
 const expired=await f.read({pin:alpha.pin,token:made.token});assert.equal(expired.status,404);assert.deepEqual(expired.body,NOT_VALID);
});

test('revoking stops every link for that result at once',async t=>{
 const f=await setup(t);
 const one=await f.alpha.share(f.alpha.results.a),two=await f.alpha.share(f.alpha.results.a),other=await f.alpha.share(f.alpha.results.b);
 for(const link of [one,two,other])assert.equal((await f.read({pin:alpha.pin,token:link.token})).status,200);
 assert.deepEqual(await f.alpha.revoke(f.alpha.results.a),{revoked:2});
 for(const link of [one,two]){const r=await f.read({pin:alpha.pin,token:link.token});assert.equal(r.status,404);assert.deepEqual(r.body,NOT_VALID);}
 assert.equal((await f.read({pin:alpha.pin,token:other.token})).status,200,"another result's link is not touched");
 const again=await f.alpha.share(f.alpha.results.a);assert.equal((await f.read({pin:alpha.pin,token:again.token})).status,200,'a new link can be made after stopping');
});

test("a token opens only its own result: A's link never shows B, and an extra result id is ignored",async t=>{
 const f=await setup(t);
 const a=await f.alpha.share(f.alpha.results.a),b=await f.alpha.share(f.alpha.results.b);
 const ra=await f.read({pin:alpha.pin,token:a.token,result_id:f.alpha.results.b,result:f.alpha.results.b},{path:`/api/shared/levelup/report?result=${f.alpha.results.b}`});
 assert.equal(ra.status,200);assert.equal(ra.body.data.result.student_name,alpha.a.name);assert.equal(ra.body.data.result.score,2);
 assert.equal(JSON.stringify(ra.body).includes(alpha.b.name),false);
 const rb=await f.read({pin:alpha.pin,token:b.token});assert.equal(rb.body.data.result.student_name,alpha.b.name);assert.equal(rb.body.data.result.score,9);
});

test("another school's PIN never opens a link",async t=>{
 const f=await setup(t);
 const a=await f.alpha.share(f.alpha.results.a),b=await f.beta.share(f.beta.results.a);
 for(const [pin,token] of [[beta.pin,a.token],[alpha.pin,b.token]]){const r=await f.read({pin,token});assert.equal(r.status,404);assert.deepEqual(r.body,NOT_VALID);}
 assert.equal((await f.read({pin:beta.pin,token:b.token})).body.data.result.student_name,beta.a.name,'the right PIN works');
});

test('brute force: after 10 wrong tries an IP gets 429, even with a real token; other IPs are not affected',async t=>{
 const f=await setup(t);
 const made=await f.alpha.share(f.alpha.results.a);
 const from='198.51.100.7';
 for(let i=0;i<10;i++){const r=await f.read({pin:alpha.pin,token:`${'B'.repeat(40)}${String(i).padStart(3,'0')}`},{from});assert.equal(r.status,404,`try ${i+1}`);}
 const blocked=await f.read({pin:alpha.pin,token:made.token},{from});
 assert.equal(blocked.status,429);assert.equal(blocked.headers['retry-after'],'600');
 assert.equal((await f.read({pin:alpha.pin,token:'C'.repeat(43)},{from})).status,429);
 assert.equal((await f.read({pin:alpha.pin,token:made.token},{from:'198.51.100.8'})).status,200);
 // Successful reads do not count as wrong tries.
 const reader='198.51.100.9';for(let i=0;i<12;i++)assert.equal((await f.read({pin:alpha.pin,token:made.token},{from:reader})).status,200);
});

test('only the teacher who owns the quiz can share or stop sharing',async t=>{
 const f=await setup(t);
 const made=await f.alpha.share(f.alpha.results.a);
 await assert.rejects(f.alpha.share(f.alpha.results.a,stranger),/Only the teacher who owns this quiz/);
 await assert.rejects(f.alpha.revoke(f.alpha.results.a,stranger),/Only the teacher who owns this quiz/);
 await assert.rejects(f.alpha.share('99999999-9999-4999-8999-999999999999'),/Only the teacher who owns this quiz/,'an unknown result looks the same');
 assert.equal((await f.read({pin:alpha.pin,token:made.token})).status,200,"the stranger's revoke did nothing");
 assert.equal((await f.alpha.db.query('select count(*)::int n from student_sso_private.levelup_report_shares')).rows[0].n,1);
 // Signed out (anon) cannot call them at all.
 await f.alpha.db.exec('set role anon');
 await assert.rejects(f.alpha.db.query(`select public.create_report_share('${f.alpha.results.a}')`),/permission denied/);
 await f.alpha.db.exec('reset role');
});

test('browser roles cannot read links or reports directly; the runtime role reads only through the function',async t=>{
 const f=await setup(t);
 const made=await f.alpha.share(f.alpha.results.a);
 for(const role of ['anon','authenticated']){
  await f.alpha.db.exec(`set role ${role}`);
  await assert.rejects(f.alpha.db.query(`select student_sso_private.levelup_read_shared_report('${sha(made.token)}')`),/permission denied/);
  await assert.rejects(f.alpha.db.query('select * from student_sso_private.levelup_report_shares'),/permission denied/);
  await f.alpha.db.exec('reset role');
 }
 await f.alpha.db.exec('set role technikh_sso_runtime');
 await assert.rejects(f.alpha.db.query('select * from student_sso_private.levelup_report_shares'),/permission denied/);
 await assert.rejects(f.alpha.db.query(`select public.create_report_share('${f.alpha.results.a}')`),/permission denied/);
 const {rows}=await f.alpha.db.query('select student_sso_private.levelup_read_shared_report($1) d',[sha(made.token)]);
 assert.equal(rows[0].d.result.student_name,alpha.a.name);
 assert.equal((await f.alpha.db.query('select student_sso_private.levelup_read_shared_report($1) d',[made.token])).rows[0].d,null,'the raw token is not a hash');
 await f.alpha.db.exec('reset role');
});

test('a link stops working when the student leaves the school',async t=>{
 const f=await setup(t);
 const made=await f.alpha.share(f.alpha.results.a);
 await f.alpha.db.query("update public.students set status='left' where id=$1",[alpha.a.id]);
 const r=await f.read({pin:alpha.pin,token:made.token});assert.equal(r.status,404);assert.deepEqual(r.body,NOT_VALID);
});
