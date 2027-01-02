// HTML Studio question picker (migration 018) and its Class 8 samples. PGlite, synthetic students only.
import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import request from 'supertest';
import {fixture,school,otherSchool,studentA,studentB,phone} from './fixtures.js';
const sql=name=>readFile(new URL(`../sql/${name}`,import.meta.url),'utf8');
const origin='https://htmlstudio.technikh.com',foreign='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const TABLES=['studio_questions','studio_question_picks','studio_question_settings'];
let f,db,seed,samples;
const act=async(student,action,payload={},inSchool=school)=>{
 await db.exec('set role technikh_sso_runtime');
 try{return (await db.query('select student_sso_private.studio_question_action($1,$2,$3,$4) r',[inSchool,student,action,JSON.stringify(payload)])).rows[0].r;}finally{await db.exec('reset role');}
};
const list=student=>act(student,'question_list'),take=(student,...ids)=>act(student,'question_take',{ids}),submit=(student,id,answer)=>act(student,'question_submit',{id,answer});
const idOf=async ref=>(await db.query('select id from student_sso_private.studio_questions where school_id=$1 and ref=$2',[school,ref])).rows[0].id;
const settings=(per,max)=>db.query('insert into student_sso_private.studio_question_settings values($1,$2,$3)',[school,per,max]);
const sorted=ids=>[...ids].sort();

before(async()=>{
 f=await fixture({HTMLSTUDIO_RPC:'html_studio_student_action'});db=f.db;
 await db.exec('create table public.student_section_enrollments(school_id uuid,student_id uuid,academic_year text,class text,section text,status text)');
 for(const name of ['004_html_studio_uuid_cloud.sql','008_student_rpc_sessions.sql','018_studio_question_picker.sql','018_studio_question_picker.sql'])await db.exec(await sql(name));
 await db.query("insert into public.students(id,school_id,admission_number,name,phone,phone_e164) values($1,$2,'00900','Synthetic Foreign',$3,$3)",[foreign,otherSchool,phone]);
 const file=await sql('seeds/class-8-comparing-quantities.sql');
 await assert.rejects(db.exec(file),/Put the school id/,'two schools: the seed asks which one');
 seed=file.replace('v_school uuid := null',`v_school uuid := '${school}'`);assert.notEqual(seed,file);
 samples=JSON.parse(file.split('$questions$')[1]);
 await db.exec(seed);await db.exec(seed); // safe to run twice
});
after(()=>f.close());
beforeEach(()=>db.exec("delete from student_sso_private.studio_question_picks;delete from student_sso_private.studio_question_settings;delete from public.student_section_enrollments;update student_sso_private.studio_questions set active=true"));

test('the list is random, complete and never has an answer in it',async()=>{
 const first=await list(studentA),second=await list(studentA);
 assert.equal(first.total,samples.length);assert.equal(first.questions.length,samples.length);assert.equal(first.max_open,5);assert.deepEqual(first.mine,[]);
 assert.notDeepEqual(first.questions.map(q=>q.id),second.questions.map(q=>q.id),'order changes');
 assert.deepEqual(Object.keys(first.questions[0]).sort(),['chapter','class','difficulty','id','question','subject','subtopic','title','topic','type']);
});

test('a question goes to one student: the second gets the rest of the choice',async()=>{
 const [a,b,c]=(await list(studentA)).questions.map(q=>q.id);
 const mine=await take(studentA,a,b);assert.deepEqual(sorted(mine.taken.map(q=>q.id)),sorted([a,b]));
 assert.ok(mine.taken.every(q=>!('right_answer' in q)&&!('explanation' in q)),'no answer before turning in');
 const other=await take(studentB,b,c);assert.deepEqual(other.taken.map(q=>q.id),[c]);assert.deepEqual(other.unavailable,[b]);
 assert.ok(!(await list(studentB)).questions.some(q=>[a,b,c].includes(q.id)));
 assert.deepEqual(sorted((await take(studentA,a,b)).taken.map(q=>q.id)),sorted([a,b]),'asking again after a lost reply is harmless');
 // The index alone holds the rule, whatever the function does.
 await assert.rejects(db.query('insert into student_sso_private.studio_question_picks(school_id,question_id,student_id) values($1,$2,$3)',[school,a,studentB]),e=>e.code==='23505');
});

test('at most 5 open questions, turning one in makes room, and the setting changes it',async()=>{
 const ids=(await list(studentA)).questions.filter(q=>q.type==='tf').map(q=>q.id);assert.ok(ids.length>=7);
 const r=await take(studentA,...ids.slice(0,7));assert.equal(r.taken.length,5);assert.equal(r.over_limit.length,2);
 await submit(studentA,r.taken[0].id,true);assert.equal((await take(studentA,...r.over_limit)).taken.length,1);
 await settings('school',2);assert.equal((await list(studentB)).max_open,2);
 const free=(await list(studentB)).questions.map(q=>q.id);assert.equal((await take(studentB,...free.slice(0,3))).taken.length,2);
});

test("unique per section: another section may take it, the same section may not",async()=>{
 await db.query("insert into public.student_section_enrollments values($1,$2,'2026-27','8','A','active'),($1,$3,'2026-27','8','B','active')",[school,studentA,studentB]);
 await settings('section',5);const id=await idOf('c8m5-ratio-1');
 assert.equal((await take(studentA,id)).taken.length,1);assert.equal((await take(studentB,id)).taken.length,1);
 await db.exec("delete from student_sso_private.studio_question_picks;update public.student_section_enrollments set section='A'");
 assert.equal((await take(studentA,id)).taken.length,1);assert.deepEqual((await take(studentB,id)).unavailable,[id]);
 assert.ok(!(await list(studentB)).questions.some(q=>q.id===id));
});

test('answers: each type, wrong shapes, other students, and only the first answer counts',async()=>{
 const [mcq,tf,fib,code]=await Promise.all(['c8m5-ratio-1','c8m5-ratio-3','c8m5-change-2','c8m5-ratio-5'].map(idOf));await take(studentA,mcq,tf,fib,code);
 for(const [id,bad] of [[mcq,'1'],[mcq,4],[mcq,1.5],[tf,1],[tf,null],[fib,['600']],[fib,['600',' ']],[fib,'600'],[code,'<p>'],[code,{html:''}]])
  await assert.rejects(submit(studentA,id,bad),e=>e.code==='22023',JSON.stringify(bad));
 await assert.rejects(submit(studentB,mcq,1),e=>e.code==='P0002','not your question');
 await assert.rejects(act(studentA,'question_take',{ids:['x']}),e=>e.code==='22023');
 await assert.rejects(act(studentA,'question_take',{ids:{}}),e=>e.code==='22023');
 await assert.rejects(act(studentA,'nope'),e=>e.code==='22023');
 const wrong=await submit(studentA,mcq,0);assert.equal(wrong.correct,false);assert.equal(wrong.right_answer,1);assert.match(wrong.explanation,/3 : 4/);
 const again=await submit(studentA,mcq,1);assert.equal(again.correct,false);assert.equal(again.answer,0);assert.equal(again.submitted_at,wrong.submitted_at);
 assert.equal((await submit(studentA,tf,true)).correct,true);
 assert.equal((await submit(studentA,fib,[' Rs 600 ','12,600.0'])).correct,true,'spaces, commas and Rs do not matter');
 assert.equal((await submit(studentA,code,{html:'<h1>Hi</h1>',css:'',js:''})).correct,null,'a person looks at code');
 const {mine}=await list(studentA);assert.equal(mine.length,4);assert.ok(mine.every(q=>q.submitted_at&&'explanation' in q));
});

test('releasing a question keeps the old answer and gives it to someone else',async()=>{
 const id=await idOf('c8m5-ratio-3');await take(studentA,id);await submit(studentA,id,false);
 assert.equal((await db.query('select student_sso_private.release_studio_question($1,$2) n',[school,'c8m5-ratio-3'])).rows[0].n,1);
 assert.equal((await take(studentB,id)).taken.length,1);assert.deepEqual((await list(studentA)).mine,[]);
 assert.equal((await db.query('select count(*)::int n from student_sso_private.studio_question_picks where question_id=$1',[id])).rows[0].n,2);
});

test('hidden questions, other schools and signed-out roles get nothing',async()=>{
 const id=await idOf('c8m5-ratio-1');await db.query('update student_sso_private.studio_questions set active=false where id=$1',[id]);
 assert.ok(!(await list(studentA)).questions.some(q=>q.id===id));assert.deepEqual((await take(studentA,id)).unavailable,[id]);
 const other=await act(foreign,'question_list',{},otherSchool);assert.equal(other.total,0);
 assert.equal((await act(foreign,'question_take',{ids:[await idOf('c8m5-ratio-2')]},otherSchool)).taken.length,0);
 await assert.rejects(act(foreign,'question_list'),e=>e.code==='42501');
 for(const role of ['anon','authenticated','technikh_sso_runtime']){
  await db.exec(`set role ${role}`);
  try{
   for(const t of TABLES)await assert.rejects(db.query(`select * from student_sso_private.${t}`),/permission denied/,`${role} ${t}`);
   await assert.rejects(db.query("select student_sso_private.release_studio_question($1,'x')",[school]),/permission denied/);
   if(role!=='technikh_sso_runtime')await assert.rejects(db.query("select student_sso_private.studio_question_action($1,$2,'question_list','{}')",[school,studentA]),/permission denied/);
  }finally{await db.exec('reset role');}
 }
});

test('the sign-in server passes the three actions on, and projects still work',async()=>{
 const req=(path,signed)=>{const r=request(f.app).post(path).set('Origin',origin).set('X-Forwarded-Proto','https');
  return signed?r.set('Cookie',signed.headers['set-cookie'][0].split(';')[0]).set('X-CSRF-Token',signed.body.csrfToken):r;};
 const signed=await req('/api/auth/login').send({admission:'00123',phone});assert.equal(signed.status,200);
 const call=(action,payload)=>req('/api/apps/htmlstudio/action',signed).send({action,payload});
 const r=await call('question_list');assert.equal(r.status,200);assert.equal(r.body.data.total,samples.length);
 const id=r.body.data.questions[0].id;assert.equal((await call('question_take',{ids:[id]})).body.data.taken[0].id,id);
 assert.equal((await call('question_submit',{id,answer:{}})).status,400);
 assert.deepEqual((await call('list')).body.data,[]);assert.equal((await call('question_delete')).status,400);
});

// Every sample answer again, worked out here and not copied.
test('the sample answers are right',()=>{
 const ratio=(a,b)=>{let x=a,y=b;while(y)[x,y]=[y,x%y];return `${a/x} : ${b/x}`;},pct=(p,n)=>p*n/100,of=(a,b)=>a/b*100,change=(a,b)=>(b-a)/a*100;
 const want={
  'ratio-1':ratio(45,60),'ratio-2':[10/5*2,15/5*2],'ratio-3':4*15===6*10,'ratio-4':[60/5,60/5*8],
  'compound-1':ratio(2*4,3*5),'compound-2':[3*8,4*9,...ratio(24,36).split(' : ').map(Number)],'compound-3':ratio(3*5,5*3)==='1 : 1','compound-4':`${3/4*80/5}`,
  'percent-1':[of(1,4),of(2,5),of(3,4)],'percent-2':`${pct(30,250)}`,'percent-3':of(15,60)===20,'percent-4':[pct(45,40),of(12,40),of(40-18-12,40)],
  'change-1':`${change(80,100)}%`,'change-2':[pct(5,12000),12000+pct(5,12000)],'change-3':100+10-pct(10,110)===100,'change-5':[240/80*100,240/80*100-240],
  'profit-1':[460-400,of(60,400)],'profit-2':`${-change(250,225)}%`,'profit-3':false,'profit-4':`Rs ${690/115*100}`,
  'discount-1':[pct(10,500),500-pct(10,500)],'discount-2':`${-change(1200,1020)}%`,'discount-3':100*.8*.9===70,'discount-5':[600/75*100,600/75*100-600],
  'tax-1':[pct(12,300),300+pct(12,300)],'tax-2':`Rs ${840/105*100}`,'tax-3':true,'tax-4':[1800,pct(18,1800),1800+pct(18,1800)]};
 for(const q of samples){
  const key=q.ref.replace('c8m5-','');
  if(q.type==='code'){assert.ok(!(key in want)&&!('answer' in q),key);continue;}
  assert.ok(key in want,key);
  if(q.type==='mcq'){assert.equal(q.options[q.answer],want[key],key);assert.equal(new Set(q.options).size,q.options.length);}
  else if(q.type==='tf')assert.equal(q.answer,want[key],key);
  else q.answer.forEach((accepted,i)=>assert.ok(Math.abs(Number(accepted[0])-want[key][i])<1e-9,`${key} gap ${i+1}`));
 }
 assert.equal(new Set(samples.map(q=>q.topic)).size,7);assert.equal(new Set(samples.map(q=>q.type)).size,4);assert.equal(new Set(samples.map(q=>q.difficulty)).size,3);
});
