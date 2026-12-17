// LevelUp quiz (migration 005): students reach quizzes only through levelup_student_action via the SSO session.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import request from 'supertest';
import {fixture,school,studentA,studentB,phone} from './fixtures.js';

const origin='https://levelup.technikh.com';
const teacher='cccccccc-cccc-4ccc-8ccc-cccccccccccc',otherTeacher='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const req=(f,method,path)=>request(f.app)[method](path).set('Origin',origin).set('X-Forwarded-Proto','https');
const cookie=r=>r.headers['set-cookie'][0].split(';')[0];
const login=(f,admission='00123')=>req(f,'post','/api/auth/login').send({admission,phone});
const act=(f,signed,action,payload={})=>req(f,'post','/api/apps/levelup/action').set('Cookie',cookie(signed)).set('X-CSRF-Token',signed.body.csrfToken).send({action,payload});

async function levelup(){
 const f=await fixture({LEVELUP_RPC:'levelup_student_action'});
 // Supabase's auth schema, reduced to what 005 uses.
 await f.db.exec(`create schema auth;create table auth.users(id uuid primary key,raw_app_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;`);
 await f.db.exec(await readFile(new URL('../sql/005_levelup_quiz.sql',import.meta.url),'utf8'));
 await f.db.query('insert into auth.users(id) values($1),($2)',[teacher,otherTeacher]);
 await f.db.query("insert into public.profiles(id,email) values($1,'t@example.test'),($2,'o@example.test')",[teacher,otherTeacher]);
 const q=async(type,text,correct,opts=[])=>(await f.db.query(`insert into public.question_bank(teacher_id,type,syllabus_tag,question_text,option_a,option_b,option_c,option_d,correct_option)
   values($1,$2,'Synthetic',$3,$4,$5,$6,$7,$8) returning id`,[teacher,type,text,opts[0]??null,opts[1]??null,opts[2]??null,opts[3]??null,correct])).rows[0].id;
 const mcq=await q('MCQ','2 + 2 = ?','B',['3','4','5','6']),fib=await q('FIB','The capital of France is ___','Paris'),html=await q('HTML','Write HTML code for a heading','<h1>Hi</h1>');
 const quiz=(await f.db.query(`insert into public.quizzes(teacher_id,title,question_count,duration_minutes,access_code,offline_mode,start_otp,submit_otp)
   values($1,'Synthetic quiz',3,10,'SYNQ1',false,null,null) returning id`,[teacher])).rows[0].id;
 for(const id of [mcq,fib,html])await f.db.query('insert into public.quiz_questions(quiz_id,question_bank_id) values($1,$2)',[quiz,id]);
 const otpQuiz=(await f.db.query(`insert into public.quizzes(teacher_id,title,question_count,duration_minutes,access_code,offline_mode,start_otp,submit_otp)
   values($1,'Offline quiz',1,10,'SYNQ2',true,'1111','2222') returning id`,[teacher])).rows[0].id;
 await f.db.query('insert into public.quiz_questions(quiz_id,question_bank_id) values($1,$2)',[otpQuiz,mcq]);
 return {...f,quiz,otpQuiz,mcq,fib,html};
}

test('student signs in, then open, start, submit, double submit and history; scoring is done in SQL',async()=>{
 const f=await levelup();try{
  const s=await login(f);assert.equal(s.status,200);
  const profile=await act(f,s,'profile');assert.equal(profile.body.data.name,'Synthetic A');assert.equal(profile.body.data.admission_number,'00123');
  const opened=await act(f,s,'open',{access_code:'synq1'});assert.equal(opened.status,200);
  assert.deepEqual([opened.body.data.title,opened.body.data.mode,opened.body.data.submitted,opened.body.data.rounds],['Synthetic quiz','regular',false,1]);
  for(const leak of ['start_otp','submit_otp','correct_option'])assert.equal(JSON.stringify(opened.body).includes('"'+leak+'"'),false);
  assert.equal((await act(f,s,'open',{access_code:'NOPE'})).body.error.message.includes('No quiz matches'),true);
  const started=await act(f,s,'start',{quiz_id:f.quiz});assert.equal(started.status,200);
  const qs=started.body.data.questions;assert.equal(qs.length,3);assert.ok(started.body.data.deadline);
  assert.equal(JSON.stringify(qs).includes('correct_option'),false,'questions come without answers');
  assert.equal(JSON.stringify(qs).includes('teacher_id'),false);
  const again=await act(f,s,'start',{quiz_id:f.quiz});assert.deepEqual(again.body.data.questions.map(x=>x.id),qs.map(x=>x.id),'resume keeps the same questions');
  assert.equal(again.body.data.deadline,started.body.data.deadline,'resume keeps the same deadline');
  const answers={[f.mcq]:'b',[f.fib]:'  paris. ',[f.html]:'<h1>Hi</h1>'};
  const sub=await act(f,s,'submit',{quiz_id:f.quiz,answers,student_name:'Forged Name',score:99});assert.equal(sub.status,200);
  assert.equal(sub.body.data.score,2,'MCQ by letter + FIB normalized; HTML waits for the teacher');assert.equal(sub.body.data.total_questions,3);
  const {rows:[row]}=await f.db.query('select student_name,admission_number,school_id,student_id,score from public.student_results');
  assert.deepEqual(row,{student_name:'Synthetic A',admission_number:'00123',school_id:school,student_id:studentA,score:2},'name from the Ledger, not the payload');
  assert.equal((await f.db.query('select count(*)::int n from public.student_responses where student_id=$1',[studentA])).rows[0].n,3);
  const dup=await act(f,s,'submit',{quiz_id:f.quiz,answers:{[f.mcq]:'B',[f.fib]:'Paris',[f.html]:'x'}});
  assert.equal(dup.status,200);assert.equal(dup.body.data.score,2,'double submit returns the saved result');assert.equal(dup.body.data.first_submit,undefined);
  assert.equal((await f.db.query('select count(*)::int n from public.student_results')).rows[0].n,1);
  assert.equal((await act(f,s,'start',{quiz_id:f.quiz})).body.data.submitted,true,'no new attempt after submitting');
  const history=await act(f,s,'history');assert.equal(history.body.data.regular.length,1);assert.equal(history.body.data.regular[0].score,2);
  const b=await login(f,'00124');assert.deepEqual((await act(f,b,'history')).body.data.regular,[],'history is per student');
 }finally{await f.close();}
});

test('OTPs, deadlines and unknown actions are enforced by the server with student-facing messages',async()=>{
 const f=await levelup();try{
  const s=await login(f);
  const bad=await act(f,s,'start',{quiz_id:f.otpQuiz,otp:'0000'});assert.equal(bad.status,400);assert.equal(bad.body.error.message,'Invalid Start OTP.');
  assert.equal((await act(f,s,'submit',{quiz_id:f.otpQuiz,answers:{}})).body.error.message,'Start the quiz first.');
  assert.equal((await act(f,s,'start',{quiz_id:f.otpQuiz,otp:'1111'})).status,200);
  assert.equal((await act(f,s,'submit',{quiz_id:f.otpQuiz,otp:'9',answers:{}})).body.error.message,'Invalid Submit OTP.');
  await f.db.query("update student_sso_private.levelup_attempts set deadline=now()-interval '91 seconds'");
  assert.equal((await act(f,s,'submit',{quiz_id:f.otpQuiz,otp:'2222',answers:{}})).body.error.message,'The submission window has ended.');
  assert.equal((await act(f,s,'list')).status,400,'cloud actions are not LevelUp actions');
  assert.equal((await act(f,s,'drop_tables')).status,400);
 }finally{await f.close();}
});

test('choice quiz: start gives a paper without answers, submit once, history and review keyed by student id',async()=>{
 const f=await levelup();try{
  const paper=[{id:f.mcq,type:'MCQ',question_text:'2 + 2 = ?',option_a:'3',option_b:'4',option_c:'5',option_d:'6',correct_option:'B'}];
  const quiz=(await f.db.query(`insert into public.quizzes(teacher_id,title,question_count,duration_minutes,access_code,choice_set_count)
    values($1,'Choice quiz',1,10,'CHQ1',2) returning id`,[teacher])).rows[0].id;
  await f.db.query('insert into public.choice_papers(quiz_id,papers) values($1,$2)',[quiz,JSON.stringify([paper,paper])]);
  const s=await login(f);assert.equal((await act(f,s,'open',{access_code:'CHQ1'})).body.data.mode,'choice');
  const started=await act(f,s,'start',{quiz_id:quiz});assert.equal(started.status,200);assert.equal(JSON.stringify(started.body).includes('correct_option'),false);
  assert.equal((await act(f,s,'submit',{quiz_id:quiz,answers:{[f.mcq]:'B'}})).body.data.first_submit,true);
  assert.equal((await act(f,s,'submit',{quiz_id:quiz,answers:{[f.mcq]:'A'}})).body.data.first_submit,undefined);
  const {rows:[attempt]}=await f.db.query('select student_id,school_id,student_name from public.choice_attempts');
  assert.deepEqual(attempt,{student_id:studentA,school_id:school,student_name:'Synthetic A'});
  assert.equal((await act(f,s,'history')).body.data.choice[0].grade,1);
  assert.equal((await act(f,s,'review',{quiz_id:quiz})).body.data.own[0].offline_mark,1);
 }finally{await f.close();}
});

test('browser roles cannot call the function, read answers or write results; teachers see only their own quizzes',async()=>{
 const f=await levelup();try{
  for(const role of ['anon','authenticated']){
   await assert.rejects(f.db.exec(`set role ${role};select student_sso_private.levelup_student_action('${school}','${studentA}','history','{}');`),/permission denied/);await f.db.exec('reset role');
   await assert.rejects(f.db.exec(`set role ${role};insert into public.student_results(quiz_id,student_name,score,total_questions) values('${f.quiz}','x',3,3);`),/permission denied/);await f.db.exec('reset role');
   await assert.rejects(f.db.exec(`set role ${role};insert into public.student_responses(quiz_id,student_name,question_text,student_answer) values('${f.quiz}','x','q','a');`),/permission denied/);await f.db.exec('reset role');
  }
  await f.db.exec('set role anon');
  await assert.rejects(f.db.query('select correct_option from public.question_bank'),/permission denied/);await f.db.exec('reset role');
  const as=async(user,sql)=>{await f.db.exec(`set role authenticated;select set_config('request.jwt.claim.sub','${user}',false);`);try{return (await f.db.query(sql)).rows;}finally{await f.db.exec("reset role;select set_config('request.jwt.claim.sub','',false);");}};
  assert.equal((await as(otherTeacher,'select * from public.quizzes')).length,0,'another teacher cannot read quizzes or their OTPs');
  assert.equal((await as(otherTeacher,'select * from public.question_bank')).length,0,'…or correct answers');
  assert.equal((await as(teacher,'select * from public.quizzes')).length,2);
  const s=await login(f);await act(f,s,'start',{quiz_id:f.quiz});await act(f,s,'submit',{quiz_id:f.quiz,answers:{}});
  assert.equal((await as(otherTeacher,'select * from public.student_results')).length,0,'results are scoped to the quiz owner');
  assert.equal((await as(otherTeacher,'select * from public.student_responses')).length,0);
  assert.equal((await as(teacher,'select * from public.student_results')).length,1);
  assert.equal((await as(teacher,"update public.student_responses set marks_assigned=1 where question_type='HTML' returning id")).length,1,'owner can mark answers');
  assert.equal((await as(otherTeacher,"update public.student_responses set marks_assigned=1 returning id")).length,0);
  await assert.rejects(f.db.exec(`set role anon;select public.choice_teacher_action('${f.quiz}','load','{}');`),/permission denied/);await f.db.exec('reset role');
 }finally{await f.close();}
});

test('a student who leaves the school (inactive) can no longer use LevelUp',async()=>{
 const f=await levelup();try{
  const s=await login(f);await f.db.query("update public.students set status='inactive' where id=$1",[studentA]);
  assert.equal((await act(f,s,'history')).status,401);
  const b=await login(f,'00124');assert.equal((await act(f,b,'history')).status,200);
  assert.ok(studentB);
 }finally{await f.close();}
});
