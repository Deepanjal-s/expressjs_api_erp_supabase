// Shared setup for the LevelUp result_report tests (migration 010, and 012 on top when tags=true).
import {readFile} from 'node:fs/promises';
import request from 'supertest';
import {fixture,school,otherSchool,studentA,studentB,phone} from './fixtures.js';
export {school,otherSchool,studentA,studentB};
export const origin='https://levelup.technikh.com';
export const teacher='cccccccc-cccc-4ccc-8ccc-cccccccccccc',foreignStudent='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
export const batch='11110000-1111-4111-8111-111111111111',missing='99999999-9999-4999-8999-999999999999';
export const NOT_FOUND='Result not found.';
export const sql=name=>readFile(new URL(`../sql/${name}`,import.meta.url),'utf8');
export const req=(f,method,path)=>request(f.app)[method](path).set('Origin',origin).set('X-Forwarded-Proto','https');
export const cookie=r=>r.headers['set-cookie'][0].split(';')[0];
export const login=(f,admission='00123')=>req(f,'post','/api/auth/login').send({admission,phone});
export const act=(f,signed,action,payload={})=>req(f,'post','/api/apps/levelup/action').set('Cookie',cookie(signed)).set('X-CSRF-Token',signed.body.csrfToken).send({action,payload});
export const report=(f,signed,result_id)=>act(f,signed,'result_report',{result_id});

export async function setup(t,{tags=false}={}){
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
 if(tags){const tagged=await sql('012_question_tags.sql');await db.exec(tagged);await db.exec(tagged);}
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

