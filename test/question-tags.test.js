// Migration 012: question_bank gets chapter, topic and subtopic, and result_report returns them for each question.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {school,studentA,studentB,NOT_FOUND,sql,login,act,report,setup} from './result-report-fixture.js';

const tagged={chapter:'Rational Numbers',topic:'Properties of rational numbers',subtopic:'Closure under addition, subtraction and multiplication of two rational numbers'};

test('012: each question in the report has chapter, topic and subtopic; untagged and old rows give null',async t=>{
 const f=await setup(t,{tags:true});
 const [one,two,three]=f.paper;
 await f.db.query('update public.question_bank set chapter=$2,topic=$3,subtopic=$4 where id=$1',[one,tagged.chapter,tagged.topic,tagged.subtopic]);
 await f.db.query("update public.question_bank set chapter='Cell' where id=$1",[two]); // one tag only
 const a=await login(f);
 const r=await report(f,a,await f.resultOf(studentA,f.paperQuiz));assert.equal(r.status,200);
 const byId=Object.fromEntries(r.body.data.questions.map(q=>[q.id,q]));
 assert.deepEqual([byId[one].syllabus_tag,byId[one].chapter,byId[one].topic,byId[one].subtopic],['Maths',tagged.chapter,tagged.topic,tagged.subtopic]);
 assert.deepEqual([byId[two].chapter,byId[two].topic,byId[two].subtopic],['Cell',null,null]);
 assert.deepEqual([byId[three].chapter,byId[three].topic,byId[three].subtopic],[null,null,null],'rows imported before 012 have no tags');
 for(const q of r.body.data.questions)for(const k of ['chapter','topic','subtopic'])assert.ok(k in q,`${k} is always present`);
});

test("012: someone else's result, a bad id and a missing id still give only 'Result not found.'",async t=>{
 const f=await setup(t,{tags:true});
 await f.db.query("update public.question_bank set chapter='Secret chapter', topic='Secret topic'");
 const a=await login(f),b=await login(f,'00124');
 const ofA=await f.resultOf(studentA,f.paperQuiz),ofB=await f.resultOf(studentB,f.paperQuiz);
 const refused=[await report(f,a,ofB),await report(f,b,ofA),await report(f,a,'99999999-9999-4999-8999-999999999999'),await report(f,a,'not-a-uuid'),await act(f,a,'result_report',{})];
 for(const r of refused){assert.equal(r.status,400);assert.equal(r.body.error.message,NOT_FOUND);assert.equal(JSON.stringify(r.body).includes('Secret'),false);}
 assert.equal(new Set(refused.map(r=>JSON.stringify(r.body))).size,1);
 // Questions in the quiz that the student was not marked on stay out, tags or not.
 const unusedTagged=(await f.db.query("select chapter from public.question_bank where id=$1",[f.unused])).rows[0].chapter;
 assert.equal(unusedTagged,'Secret chapter');
 const own=await report(f,a,ofA);
 assert.equal(own.body.data.questions.some(q=>q.id===f.unused),false);
});

test('012: safe to run twice, keeps the grants, keeps existing tags, and refuses to run before 010',async t=>{
 const f=await setup(t,{tags:true}); // setup already ran 012 twice
 const cols=(await f.db.query("select column_name,data_type,is_nullable from information_schema.columns where table_schema='public' and table_name='question_bank' and column_name in ('chapter','topic','subtopic') order by column_name")).rows;
 assert.deepEqual(cols,[{column_name:'chapter',data_type:'text',is_nullable:'YES'},{column_name:'subtopic',data_type:'text',is_nullable:'YES'},{column_name:'topic',data_type:'text',is_nullable:'YES'}]);
 await f.db.query("update public.question_bank set chapter='Kept' where id=$1",[f.paper[0]]);
 await f.db.exec(await sql('012_question_tags.sql'));
 assert.equal((await f.db.query('select chapter from public.question_bank where id=$1',[f.paper[0]])).rows[0].chapter,'Kept','a third run does not wipe tags');
 const id=await f.resultOf(studentA,f.paperQuiz);
 for(const role of ['anon','authenticated','technikh_sso_runtime']){
  await f.db.exec(`set role ${role}`);
  try{await assert.rejects(f.db.query(`select student_sso_private.levelup_result_report('${school}','${studentA}','{"result_id":"${id}"}')`),/permission denied/,role);}
  finally{await f.db.exec('reset role');}
 }
 const a=await login(f);
 assert.equal((await report(f,a,id)).body.data.questions.find(q=>q.id===f.paper[0]).chapter,'Kept','runtime still reaches it through the action');
 // A database without 010 stops with a clear message and changes nothing.
 const bare=new PGlite();t.after(()=>bare.close());
 await bare.exec("create schema student_sso_private;create table public.question_bank(id uuid primary key,syllabus_tag text not null)");
 await assert.rejects(bare.exec(await sql('012_question_tags.sql')),/Apply 010_levelup_result_report.sql before 012/);
 assert.equal((await bare.query("select count(*)::int n from information_schema.columns where table_name='question_bank' and column_name='chapter'")).rows[0].n,0);
});
