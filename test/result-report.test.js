// LevelUp 'result_report' (migration 010): a student opens one of their own results as a report.
// Same data as the teacher report, filtered by the session's school and student. Anything else is "Result not found."
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import request from 'supertest';
import {fixture,school,otherSchool,studentA,studentB,phone} from './fixtures.js';

const origin='https://levelup.technikh.com';
const teacher='cccccccc-cccc-4ccc-8ccc-cccccccccccc',foreignStudent='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const batch='11110000-1111-4111-8111-111111111111',missing='99999999-9999-4999-8999-999999999999';
const NOT_FOUND='Result not found.';
const sql=name=>readFile(new URL(`../sql/${name}`,import.meta.url),'utf8');
const req=(f,method,path)=>request(f.app)[method](path).set('Origin',origin).set('X-Forwarded-Proto','https');
const cookie=r=>r.headers['set-cookie'][0].split(';')[0];
const login=(f,admission='00123')=>req(f,'post','/api/auth/login').send({admission,phone});
const act=(f,signed,action,payload={})=>req(f,'post','/api/apps/levelup/action').set('Cookie',cookie(signed)).set('X-CSRF-Token',signed.body.csrfToken).send({action,payload});
const report=(f,signed,result_id)=>act(f,signed,'result_report',{result_id});

async function setup(t){
 const f=await fixture({LEVELUP_RPC:'levelup_student_action'});
 t.after(()=>f.close());
 const {db}=f;
 await db.exec(`create schema auth;create table auth.users(id uuid primary key,raw_app_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
  insert into auth.users(id) values('${teacher}');
  create table public.users(id uuid primary key,school_id uuid not null references public.schools(id));
  insert into public.users values('${teacher}','${school}');
  create table public.student_section_enrollments(school_id uuid,student_id uuid,academic_year text,class text,section text,roll_number text,status text);
  create function public.section_roll_key(roll text) returns text language sql immutable as $$select coalesce(nullif(ltrim(trim(roll),'0'),''),'0')$$;
  insert into public.students(id,school_id,admission_number,name,phone,phone_e164) values('${foreignStudent}','${otherSchool}','00125','Synthetic Foreign','${phone}','${phone}');
  insert into public.student_section_enrollments values
   ('${school}','${studentA}','2026-27','6','A','12','active'),('${school}','${studentA}','2026-27','6','B','40','active'),
   ('${school}','${studentB}','2026-27','6','A','13','active');`);
 await db.exec(await sql('005_levelup_quiz.sql'));
 await db.exec(await sql('006_levelup_omr.sql'));
 const migration=await sql('010_levelup_result_report.sql');
 await db.exec(migration);await db.exec(migration); // safe to run twice
 await db.query("insert into public.profiles(id,email) values($1,'t@example.test')",[teacher]);
 const q=async(text,tag,correct)=>(await db.query(`insert into public.question_bank(teacher_id,type,syllabus_tag,question_text,option_a,option_b,option_c,option_d,correct_option)
   values($1,'MCQ',$2,$3,'Opt A','Opt B','Opt C','Opt D',$4) returning id`,[teacher,tag,text,correct])).rows[0].id;
 // Online quiz: 2 questions. Paper quiz: 3 questions.
 const online=[await q('Synthetic online 1?','Maths','A'),await q('Synthetic online 2?','Physics','B')];
 const onlineQuiz=(await db.query(`insert into public.quizzes(teacher_id,title,question_count,duration_minutes,access_code)
   values($1,'Synthetic online quiz',2,10,'SYNR1') returning id`,[teacher])).rows[0].id;
 for(const id of online)await db.query('insert into public.quiz_questions(quiz_id,question_bank_id) values($1,$2)',[onlineQuiz,id]);
 const unused=await q('Synthetic not in any result?','Chemistry','C');
 await db.query('insert into public.quiz_questions(quiz_id,question_bank_id) values($1,$2)',[onlineQuiz,unused]);
 await db.query('update public.quizzes set question_count=2,is_random=true where id=$1',[onlineQuiz]);
 const paper=[await q('Synthetic paper 1?','Maths','A'),await q('Synthetic paper 2?','Biology','A'),await q('Synthetic paper 3?','Biology','A')];
 const paperQuiz=(await db.query(`insert into public.quizzes(teacher_id,title,question_count,duration_minutes,access_code)
   values($1,'Synthetic paper quiz',3,15,'SYNP1') returning id`,[teacher])).rows[0].id;
 for(const id of paper)await db.query('insert into public.quiz_questions(quiz_id,question_bank_id) values($1,$2)',[paperQuiz,id]);
 const as=async(query,params=[])=>{await db.exec('set role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[teacher]);
  try{return (await db.query(query,params)).rows;}finally{await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");}};
 const assignment=(await as('select (public.assign_omr_quiz($1,$2,$3,$4)).id',[paperQuiz,'2026-27','6','A']))[0].id;
 const map=Object.fromEntries(paper.map((id,i)=>[`q${i+1}`,{question_id:id}]));
 await as('select public.save_quiz_omr_layout($1,$2)',[paperQuiz,JSON.stringify({template_name:'synthetic',roll_digits:4,question_fields:{default:map},
  answer_key:{default:{[paper[0]]:{correct_options:['A'],selection_mode:'all'},[paper[1]]:{correct_options:['A','C'],selection_mode:'all'},[paper[2]]:{correct_options:['A'],selection_mode:'all'}}}})]);
 await as('select public.import_omr_batch_v2($1,$2,$3,$4)',[batch,paperQuiz,assignment,JSON.stringify([
  {roll_number:'0012',answers:{q1:'A',q2:'B',q3:''}},{roll_number:'0013',answers:{q1:'A',q2:'AC',q3:'A'}}])]);
 const resultOf=async(student,quiz)=>(await db.query('select id from public.student_results where student_id=$1 and quiz_id=$2',[student,quiz])).rows[0]?.id;
 return {...f,online,unused,onlineQuiz,paper,paperQuiz,resultOf};
}

test('a student opens their own paper result: answers, key, marking and only their own class section',async t=>{
 const f=await setup(t);
 const a=await login(f);assert.equal(a.status,200);
 const id=await f.resultOf(studentA,f.paperQuiz);
 const r=await report(f,a,id);assert.equal(r.status,200);
 const d=r.body.data;
 assert.equal(d.title,'Synthetic paper quiz');
 assert.deepEqual([d.result.id,d.result.source,d.result.score,d.result.max_score,d.result.total_questions,d.result.student_name,d.result.admission_number],
  [id,'omr',2,9,3,'Synthetic A','00123']);
 assert.deepEqual(d.result.response_snapshot.map(x=>x.omr_outcome),['correct','wrong','skipped']);
 assert.deepEqual(d.result.response_snapshot[1].omr_correct_options,['A','C'],'decision: students see the paper answer key');
 assert.deepEqual(d.layout,{points_correct:3,points_wrong:-1,points_skipped:0});
 assert.deepEqual(d.sections,[{academic_year:'2026-27',class:'6',section:'A'}],'the assigned section the student is in, not 6 B');
 assert.deepEqual(d.questions.map(q=>q.id).sort(),[...f.paper].sort());
 assert.deepEqual(Object.keys(d.questions[0]).sort(),['correct_option','id','option_a','option_b','option_c','option_d','question_text','syllabus_tag','type']);
 const text=JSON.stringify(r.body);
 for(const leak of ['teacher_id','Synthetic B',studentB,studentA,school,'00124','phone','"roll_number"'])assert.equal(text.includes(leak),false,leak);
});

test('online result: own report works, with the response rows when the snapshot is empty, and only the questions answered',async t=>{
 const f=await setup(t);
 const a=await login(f);
 const started=await act(f,a,'start',{quiz_id:f.onlineQuiz});assert.equal(started.status,200);
 const asked=started.body.data.questions.map(q=>q.id);assert.equal(asked.length,2);
 assert.equal((await act(f,a,'submit',{quiz_id:f.onlineQuiz,answers:{[asked[0]]:'A'}})).status,200);
 const id=await f.resultOf(studentA,f.onlineQuiz);
 let d=(await report(f,a,id)).body.data;
 assert.equal(d.result.source,'online');assert.equal(d.layout,null);assert.deepEqual(d.sections,[]);
 assert.deepEqual(d.questions.map(q=>q.id).sort(),[...asked].sort(),'questions the student was not given are not sent');
 assert.equal(d.result.response_snapshot.length,2);assert.deepEqual(d.responses,[]);
 await f.db.query("update public.student_results set response_snapshot='[]' where id=$1",[id]);
 d=(await report(f,a,id)).body.data;
 assert.equal(d.responses.length,2);assert.deepEqual(d.questions.map(q=>q.id).sort(),[...asked].sort());
 assert.deepEqual(Object.keys(d.responses[0]).sort(),['marks_assigned','question_bank_id','question_order','question_text','question_type','student_answer']);
});

test("another student's result, a bad id, a missing id and a wrong school all give the same 'Result not found.'",async t=>{
 const f=await setup(t);
 const a=await login(f),b=await login(f,'00124');
 const ofA=await f.resultOf(studentA,f.paperQuiz),ofB=await f.resultOf(studentB,f.paperQuiz);
 assert.equal((await report(f,b,ofB)).status,200,'B can open their own');
 const refused=[await report(f,b,ofA),await report(f,a,ofB),await report(f,a,missing),await report(f,a,'not-a-uuid'),await report(f,a,''),
  await report(f,a,`${ofA}' or '1'='1`),await act(f,a,'result_report',{}),await report(f,a,ofA.toUpperCase()+'0')];
 for(const r of refused){assert.equal(r.status,400);assert.equal(r.body.error.message,NOT_FOUND);assert.equal(r.body.data,undefined);}
 assert.deepEqual(new Set(refused.map(r=>JSON.stringify(r.body))).size,1,'every refusal is byte-for-byte the same');
 // Wrong school: the result row is in another school, or the session is for a student of another school.
 await f.db.query('update public.student_results set school_id=$1 where id=$2',[otherSchool,ofA]);
 assert.equal((await report(f,a,ofA)).body.error.message,NOT_FOUND);
 await f.db.query('update public.student_results set school_id=$1 where id=$2',[school,ofA]);
 await f.db.exec('set role technikh_sso_runtime');
 try{await assert.rejects(f.db.query("select student_sso_private.levelup_student_action($1,$2,'result_report',$3)",[otherSchool,foreignStudent,JSON.stringify({result_id:ofA})]),{message:NOT_FOUND});}
 finally{await f.db.exec('reset role');}
 assert.equal((await report(f,a,ofA)).status,200,'the restored row opens again');
});

test('signed out gets 401; browser roles cannot call the report function; other actions still work',async t=>{
 const f=await setup(t);
 const id=await f.resultOf(studentA,f.paperQuiz);
 const none=await req(f,'post','/api/apps/levelup/action').send({action:'result_report',payload:{result_id:id}});assert.equal(none.status,401);
 const a=await login(f);
 assert.equal((await req(f,'post','/api/auth/logout').set('Cookie',cookie(a)).set('X-CSRF-Token',a.body.csrfToken).send({})).status,204);
 assert.equal((await report(f,a,id)).status,401,'after sign-out');
 for(const role of ['anon','authenticated']){
  for(const call of [`student_sso_private.levelup_result_report('${school}','${studentA}','{"result_id":"${id}"}')`,`student_sso_private.levelup_student_action('${school}','${studentA}','result_report','{"result_id":"${id}"}')`,
   `student_sso_private.levelup_student_action_v9('${school}','${studentA}','history','{}')`]){
   await f.db.exec(`set role ${role}`);
   try{await assert.rejects(f.db.query(`select ${call}`),/permission denied/);}finally{await f.db.exec('reset role');}
  }
 }
 await f.db.exec('set role technikh_sso_runtime');
 try{await assert.rejects(f.db.query(`select student_sso_private.levelup_result_report('${school}','${studentA}','{}')`),/permission denied/,'runtime reaches it only through the action');}
 finally{await f.db.exec('reset role');}
 const b=await login(f,'00124');
 const history=await act(f,b,'history');assert.equal(history.status,200);assert.equal(history.body.data.regular[0].source,'omr');
 assert.equal((await act(f,b,'profile')).body.data.name,'Synthetic B');
 await f.db.query("update public.students set status='inactive' where id=$1",[studentB]);
 assert.equal((await report(f,b,await f.resultOf(studentB,f.paperQuiz))).status,401,'an inactive student cannot open reports');
});
