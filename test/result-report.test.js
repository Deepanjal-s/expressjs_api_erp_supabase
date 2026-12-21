// LevelUp 'result_report' (migration 010): a student opens one of their own results as a report.
// Same data as the teacher report, filtered by the session's school and student. Anything else is "Result not found."
// Every test runs twice: on 010 alone, and on 010 + 012 (012 redefines the function to add the question tags).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {school,otherSchool,studentA,studentB,foreignStudent,missing,NOT_FOUND,req,cookie,login,act,report,setup} from './result-report-fixture.js';

for(const tags of [false,true]){
const mode=tags?' [010 + 012]':' [010]';
test('a student opens their own paper result: answers, key, marking and only their own class section'+mode,async t=>{
 const f=await setup(t,{tags});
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
 assert.deepEqual(Object.keys(d.questions[0]).sort(),['correct_option','id','option_a','option_b','option_c','option_d','question_text','syllabus_tag','type',...(tags?['chapter','subtopic','topic']:[])].sort());
 const text=JSON.stringify(r.body);
 for(const leak of ['teacher_id','Synthetic B',studentB,studentA,school,'00124','phone','"roll_number"'])assert.equal(text.includes(leak),false,leak);
});

test('online result: own report works, with the response rows when the snapshot is empty, and only the questions answered'+mode,async t=>{
 const f=await setup(t,{tags});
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

test("another student's result, a bad id, a missing id and a wrong school all give the same 'Result not found.'"+mode,async t=>{
 const f=await setup(t,{tags});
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

test('signed out gets 401; browser roles cannot call the report function; other actions still work'+mode,async t=>{
 const f=await setup(t,{tags});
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
}
