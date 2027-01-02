// HTML Studio question picker (migration 018) and its Class 8 questions. PGlite, synthetic students only.
// PGlite has one connection: students at the same moment are tested in test/question-picker-race.sh on a real PostgreSQL.
import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import request from 'supertest';
import {pgcrypto} from '@electric-sql/pglite/contrib/pgcrypto';
import {fixture,school,otherSchool,studentA,studentB,phone} from './fixtures.js';
const sql=name=>readFile(new URL(`../sql/${name}`,import.meta.url),'utf8');
const origin='https://htmlstudio.technikh.com',P='student_sso_private';
const studentC='cccccccc-cccc-4ccc-8ccc-cccccccccccc',foreign='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',noSection='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const teacher='10000000-0000-4000-8000-000000000001',otherTeacher='10000000-0000-4000-8000-000000000002',stranger='10000000-0000-4000-8000-000000000003';
let f,db,samples,round;
const one=async(query,values=[])=>Object.values((await db.query(query,values)).rows[0])[0];
const act=async(student,action,payload={},inSchool=school)=>{
 await db.exec('set role technikh_sso_runtime');
 try{return await one(`select ${P}.${action==='question_upload'?'studio_question_upload':'studio_question_action'}($1,$2,$3,$4)`,[inSchool,student,action,JSON.stringify(payload)]);}finally{await db.exec('reset role');}
};
const staff=async(user,action,payload={})=>{
 await db.exec('set role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
 try{return await one('select public.studio_teacher_questions($1,$2)',[action,JSON.stringify(payload)]);}finally{await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");}
};
const makeRound=(p={})=>one(`select ${P}.create_question_round($1,$2,$3)`,[school,teacher,JSON.stringify({title:'Test',minutes:30,...p})]);
const list=(student,code=round.access_code)=>act(student,'question_list',{code}),take=(student,ids,code=round.access_code)=>act(student,'question_take',{code,ids});
const idOf=ref=>one(`select id from ${P}.studio_questions where school_id=$1 and ref=$2`,[school,`c8m5-${ref}`]);
const enroll=(student,cls,section,year='2026-27')=>db.query("insert into public.student_section_enrollments values($1,$2,$3,$4,$5,null,'active')",[school,student,year,cls,section]);
const ids=set=>set.questions.map(q=>q.id).sort();
const families=(questions,n)=>{const seen=new Set();return questions.filter(q=>!seen.has(q.family)&&seen.add(q.family)).slice(0,n).map(q=>q.id);};

before(async()=>{
 f=await fixture({HTMLSTUDIO_RPC:'html_studio_student_action'},{extensions:{pgcrypto}});db=f.db;
 await db.exec(`create schema auth;create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  grant usage on schema auth to anon,authenticated;grant execute on function auth.uid() to anon,authenticated;
  create table public.users(id uuid primary key,school_id uuid);
  insert into public.users values('${teacher}','${school}'),('${otherTeacher}','${school}');
  create function public.ledger_school_id() returns uuid language sql stable as $$select '${school}'::uuid$$;
  create function public.has_ledger_access() returns boolean language sql stable as $$select false$$;
  create function public.is_ledger_admin() returns boolean language sql stable as $$select false$$;
  create table public.student_section_enrollments(school_id uuid,student_id uuid,academic_year text,class text,section text,roll_number text,status text);
  alter table public.students add column class text,add column section text;`);
 for(const name of ['004_html_studio_uuid_cloud.sql','008_student_rpc_sessions.sql'])await db.exec(await sql(name));
 await assert.rejects(db.exec(await sql('018_studio_question_picker.sql')),/Apply 009/);await db.exec('rollback').catch(()=>{});
 for(const name of ['009_class_pins_passwords.sql','018_studio_question_picker.sql','018_studio_question_picker.sql','019_studio_question_upload.sql','019_studio_question_upload.sql'])await db.exec(await sql(name));
 await db.query(`insert into public.students(id,school_id,admission_number,name,phone,phone_e164) values($1,$2,'00125','Synthetic C',$3,$3),($4,$2,'00126','Synthetic D',$3,$3),($5,$6,'00900','Synthetic Foreign',$3,$3)`,[studentC,school,phone,noSection,foreign,otherSchool]);
 const file=await sql('seeds/class-8-comparing-quantities.sql');
 await assert.rejects(db.exec(file),/Put the school id/,'two schools: the seed asks which one');
 const seed=file.replace('v_school uuid := null',`v_school uuid := '${school}'`);assert.notEqual(seed,file);
 samples=JSON.parse(file.split('$questions$')[1]);await db.exec(seed);await db.exec(seed); // safe to run twice
});
after(()=>f.close());
beforeEach(async()=>{
 await db.exec(`delete from ${P}.studio_question_picks;delete from ${P}.studio_question_sets;delete from ${P}.studio_question_rounds;delete from ${P}.studio_question_settings;
  delete from public.student_section_enrollments;update ${P}.studio_questions set active=true;update public.students set class=null,section=null`);
 await enroll(studentA,'8','A');await enroll(studentB,'8','A');await enroll(studentC,'8','B');round=await makeRound();
});

test('the list: random order, everything free in the section, never an answer',async()=>{
 const first=await list(studentA),second=await list(studentA);
 assert.equal(first.questions.length,samples.length);assert.equal(first.size,5);assert.equal(first.set,null);assert.equal(first.round,'Test');
 assert.notDeepEqual(first.questions.map(q=>q.id),second.questions.map(q=>q.id));
 assert.deepEqual(Object.keys(first.questions[0]).sort(),['chapter','class','difficulty','family','id','question','subject','subtopic','title','topic','type']);
 assert.doesNotMatch(JSON.stringify(first),new RegExp(`${round.start_otp}|${round.submit_otp}`));
});

test('taking: one student per class section, another section can have the same, and no answers or OTPs in the set',async()=>{
 const [a,b,c]=families((await list(studentA)).questions.filter(q=>q.title!=='Discount first, then GST'),3);
 const mine=await take(studentA,[a,b]);assert.deepEqual(ids(mine.set),[a,b].sort());assert.ok(!('questions' in mine),'no second list when nothing was taken');
 assert.ok(mine.set.questions.every(q=>!('right_answer' in q)&&!('explanation' in q)&&!('ref' in q)&&!('correct' in q)));
 assert.equal(mine.set.start_hash,createHash('sha256').update(`${mine.set.start_salt}:${round.start_otp}`).digest('hex'),'the PC can check the Start OTP itself');
 assert.doesNotMatch(JSON.stringify(mine),new RegExp(`${round.start_otp}|${round.submit_otp}`));
 const classmate=await take(studentB,[b,c]);assert.deepEqual(ids(classmate.set),[c]);assert.deepEqual(classmate.unavailable,[b]);
 assert.ok(classmate.questions.length&&!classmate.questions.some(q=>[a,b,c].includes(q.id)),'a new list comes with it');
 assert.notEqual(classmate.set.start_salt,mine.set.start_salt);
 assert.deepEqual(ids((await take(studentC,[a,b,c])).set),[a,b,c].sort(),'8B');
 assert.deepEqual(ids((await take(studentA,[a,b])).set),[a,b].sort(),'asking again after a lost reply changes nothing');
 assert.deepEqual(ids((await list(studentA)).set),[a,b].sort(),'the access code brings the set back on any PC');
 // The database refuses a repeat, whatever a function does.
 const set=await one(`select id from ${P}.studio_question_sets where student_id=$1`,[studentB]);
 await assert.rejects(db.query(`insert into ${P}.studio_question_picks(set_id,question_id,school_id,class_key,section_key,place) values($1,$2,$3,'8','a',9)`,[set,a,school]),e=>e.code==='23505');
 await assert.rejects(db.query(`insert into ${P}.studio_question_picks(set_id,question_id,school_id,class_key,section_key,place) values($1,$2,$3,'8','b',9)`,[set,await idOf('tax-3'),school]),e=>e.code==='23503','a pick cannot claim another section');
});

test('the section comes from the student record, also without an enrolment row and however it is written',async()=>{
 await db.exec('delete from public.student_section_enrollments');
 await db.query("update public.students set class='Class 8',section=' a ' where id=$1",[studentA]);await enroll(studentB,'8 ','A');
 await db.query("update public.students set class='8',section='B' where id=$1",[studentC]);
 const id=await idOf('ratio-1-v1');
 assert.equal((await act(studentA,'question_take',{code:round.access_code,ids:[id],class:'8',section:'Z'})).set.questions.length,1,'what the page says about the section is ignored');
 assert.deepEqual((await take(studentB,[id])).unavailable,[id],'classmates, although one has only the student record');
 assert.equal((await take(studentC,[id])).set.questions.length,1);
 assert.deepEqual(await list(noSection),{problem:'no_section'});assert.deepEqual(await take(noSection,[id]),{problem:'no_section'});
});

test('at most 5 in a set, never two variants of one question, and the size can be changed',async()=>{
 const free=(await list(studentA)).questions,six=families(free,6);
 const r=await take(studentA,six);assert.equal(r.set.questions.length,5);assert.deepEqual(r.left_out,[six[5]]);
 const variants=await Promise.all(['tax-1-v1','tax-1-v2'].map(idOf)),b=await take(studentB,variants);
 assert.equal(b.set.questions.length+b.unavailable.length,1+b.unavailable.length);assert.equal(new Set(b.set.questions.map(q=>q.title)).size,1);
 assert.ok(!(await list(studentB)).questions.some(q=>q.family==='c8m5-tax-1'));
 const next=await makeRound({set_size:2});
 assert.deepEqual((await take(studentB,[await idOf('tax-1-v3')],next.access_code)).left_out.length,1,'also not in a later round');
 assert.equal((await take(studentB,families((await list(studentB,next.access_code)).questions,3),next.access_code)).set.questions.length,2);
 await db.query(`insert into ${P}.studio_question_settings values($1,3)`,[school]);assert.equal((await list(studentC)).size,3);
});

test('rounds: wrong code, other class or section, chapter, closed, hidden questions, other school',async()=>{
 assert.deepEqual(await list(studentA,'NOPE'),{problem:'code'});assert.deepEqual(await act(studentA,'question_list'),{problem:'code'});
 assert.equal((await list(studentA,` ${round.access_code.toLowerCase()} `)).round,'Test','capitals and spaces do not matter');
 const onlyB=await makeRound({class:'8',section:'b'});assert.deepEqual(await list(studentA,onlyB.access_code),{problem:'wrong_class'});assert.ok((await list(studentC,onlyB.access_code)).questions.length);
 const other=await makeRound({chapter:'9. Something else'});assert.deepEqual((await list(studentA,other.access_code)).questions,[]);
 const id=await idOf('tax-3');assert.deepEqual((await take(studentA,[id],other.access_code)).unavailable,[id]);
 await db.query(`update ${P}.studio_questions set active=false where id=$1`,[id]);assert.deepEqual((await take(studentA,[id])).unavailable,[id]);
 await take(studentA,[await idOf('tax-2-v1')]);await staff(teacher,'close',{id:round.id});
 assert.deepEqual(await list(studentB),{problem:'code'});const mine=await list(studentA);assert.equal(mine.set.questions.length,1);assert.deepEqual(mine.questions,[]);
 assert.deepEqual(await act(foreign,'question_list',{code:round.access_code},otherSchool),{problem:'code'});
 await assert.rejects(act(foreign,'question_list',{code:round.access_code}),e=>e.code==='42501');
 for(const bad of [{ids:['x']},{ids:{}},{ids:[]},{}])await assert.rejects(act(studentA,'question_take',{code:round.access_code,...bad}),e=>e.code==='22023');
 await assert.rejects(act(studentA,'nope'),e=>e.code==='22023');
});

test('staff: own rounds only, and a set that is not used can be freed',async()=>{
 const made=await staff(teacher,'create',{title:'Friday',minutes:20});
 assert.match(made.access_code,/^[0-9A-F]{6}$/);assert.match(made.start_otp,/^\d{6}$/);assert.match(made.submit_otp,/^\d{6}$/);assert.notEqual(made.start_otp,made.submit_otp);
 assert.equal((await staff(teacher,'list')).length,2);assert.deepEqual(await staff(otherTeacher,'list'),[]);
 for(const bad of [{},{title:'x'},{title:'x',minutes:'a'},{title:'x',minutes:20,set_size:0}])await assert.rejects(staff(teacher,'create',bad),/Enter a title/);
 const id=await idOf('tax-1-v1');await take(studentA,[id]);
 assert.deepEqual((await staff(teacher,'sets',{id:round.id})).map(s=>[s.admission_number,s.questions]),[['00123',1]]);
 for(const action of ['sets','close','release'])await assert.rejects(staff(otherTeacher,action,{id:round.id,student:studentA}),/Round not found/);
 await assert.rejects(staff(stranger,'list'),/not linked to a school/);
 assert.equal(await staff(teacher,'release',{id:round.id,student:studentA}),true);
 assert.deepEqual(ids((await take(studentB,[id])).set),[id]);assert.equal((await list(studentA)).set,null);
 await db.query(`update ${P}.studio_question_sets set uploaded_at=now() where student_id=$1`,[studentB]);
 await assert.rejects(staff(teacher,'release',{id:round.id,student:studentB}),/was uploaded/);assert.deepEqual(await take(studentB,[id]),{problem:'uploaded'});
 assert.equal(await one(`select ${P}.release_studio_section($1,'8','a')`,[school]),1);assert.ok((await take(studentA,[id])).set.questions.length);
 assert.equal((await staff(teacher,'sets',{id:round.id})).length,2,'an uploaded set stays in the list after the section is freed');
});

test('marking: what counts as the same answer, and what does not',async()=>{
 const same=async(a,b)=>one(`select ${P}.studio_answer_key($1)=${P}.studio_answer_key($2)`,[a,b]);
 for(const [a,b] of [['25','25%'],['25',' 25 % '],['50','Rs 50'],['50','Rs. 50/-'],['50','₹50'],['50','50.'],['0.5','.5'],['12.5','12.50'],['1200','1,200'],['120000','1,20,000'],['1,200','1200 rupees'],['50','५०'],['50','౫౦'],['Cube',' cube ']])assert.equal(await same(a,b),true,`${a} = ${b}`);
 for(const [a,b] of [['25','2,5'],['40','4 0'],['75','7,5'],['1200','12,00'],['25','2.5'],['5','-5'],['25','25 30'],['25',''],['1','%']])assert.equal(await same(a,b),false,`${a} <> ${b}`);
 const right=(ref,answer)=>one(`select ${P}.studio_answer_right(q,$2) from ${P}.studio_questions q where ref=$1 and school_id='${school}'`,[`c8m5-${ref}`,answer===undefined?null:JSON.stringify(answer)]);
 assert.equal(await right('percent-1-v1',['25%','40 %','75']),true);assert.equal(await right('percent-1-v1',['2,5','4 0','7,5']),false);
 assert.equal(await right('change-2-v1',['600','12600']),true);
 for(const odd of [undefined,null,[],['25'],'25',{},['25','40',null],['25','40',['75']]])assert.equal(await right('percent-1-v1',odd),false,JSON.stringify(odd));
 assert.equal(await right('tax-3',true),true);assert.equal(await right('tax-3','true'),false);assert.equal(await right('ratio-5-v1',{html:'x'}),null,'a person looks at code');
});

test('a question that a student has keeps its text and answer',async()=>{
 const load=q=>db.query(`select ${P}.import_studio_questions($1,$2)`,[school,JSON.stringify([q])]),q=samples.find(x=>x.ref==='c8m5-ratio-1-v1');
 await load({...q,options:q.options.slice(0,4),explanation:q.explanation});await take(studentA,[await idOf('ratio-1-v1')]);
 for(const change of [{options:['3 : 4','4 : 3'],answer:0},{answer:(q.answer+1)%4},{question:'Other?'},{type:'tf',options:null,answer:true}])await assert.rejects(load({...q,...change}),/already/);
 await load({...q,topic:'Ratios'});await load(q);
 await assert.rejects(load({...samples.find(x=>x.type==='fib'),ref:'new',answer:[['1']]}),/do not match/);
});

test('closed to every API role, except through the functions made for it',async()=>{
 for(const role of ['anon','authenticated','technikh_sso_runtime']){
  await db.exec(`set role ${role}`);
  try{
   for(const t of ['questions','question_settings','question_rounds','question_sets','question_picks'])await assert.rejects(db.query(`select * from ${P}.studio_${t}`),/permission denied/,`${role} ${t}`);
   await assert.rejects(db.query(`select ${P}.release_studio_section($1,'8','A')`,[school]),/permission denied/);
   await assert.rejects(db.query(`select ${P}.create_question_round($1,null,'{}')`,[school]),/permission denied/);
   if(role!=='technikh_sso_runtime')await assert.rejects(db.query(`select ${P}.studio_question_action($1,$2,'question_list','{}')`,[school,studentA]),/permission denied/);
   if(role!=='authenticated')await assert.rejects(db.query("select public.studio_teacher_questions('list')"),/permission denied/);
  }finally{await db.exec('reset role');}
 }
});

test('the sign-in server passes the actions on; a school without 018 gets a clear message; projects still work',async()=>{
 const req=(path,signed)=>{const r=request(f.app).post(path).set('Origin',origin).set('X-Forwarded-Proto','https');
  return signed?r.set('Cookie',signed.headers['set-cookie'][0].split(';')[0]).set('X-CSRF-Token',signed.body.csrfToken):r;};
 const signed=await req('/api/auth/login').send({admission:'00123',phone});assert.equal(signed.status,200);
 const call=(action,payload)=>req('/api/apps/htmlstudio/action',signed).send({action,payload}),code=round.access_code;
 const r=await call('question_list',{code});assert.equal(r.status,200);const id=r.body.data.questions[0].id;
 assert.equal((await call('question_take',{code,ids:[id]})).body.data.set.questions[0].id,id);
 assert.deepEqual((await call('list')).body.data,[]);assert.equal((await call('question_delete')).status,400);
 await db.exec(`alter function ${P}.studio_question_action(uuid,uuid,text,jsonb) rename to hidden_action`);
 try{const missing=await call('question_list',{code});assert.equal(missing.status,503);assert.equal(missing.body.error.code,'APP_NOT_CONFIGURED');}
 finally{await db.exec(`alter function ${P}.hidden_action(uuid,uuid,text,jsonb) rename to studio_question_action`);}
});

test('upload: Submit OTP, all answers once, marks, both times, and a late upload is accepted',async()=>{
 const wanted=await Promise.all(['ratio-1-v1','tax-3','percent-1-v1','ratio-5-v1','tax-2-v1'].map(idOf)),[mcq,tf,fib,code,empty]=wanted;
 const {set}=await take(studentA,wanted),start=Date.now()-3*3600e3,times={started_at:new Date(start).toISOString(),finished_at:new Date(start+30*60e3).toISOString()};
 const right=samples.find(q=>q.ref==='c8m5-ratio-1-v1').answer,answers={[mcq]:right,[tf]:false,[fib]:['25%','40','75'],[code]:{html:'<h1>Hi</h1>',css:'',js:''}};
 const upload=(student,p={})=>act(student,'question_upload',{set_id:set.id,otp:round.submit_otp,answers,...times,...p});
 for(const otp of ['000000x',round.start_otp,undefined,null])assert.deepEqual(await upload(studentA,{otp}),{problem:'otp'});
 assert.equal((await list(studentA)).set.uploaded_at,null,'nothing is saved with a wrong OTP');
 await assert.rejects(upload(studentB),e=>e.code==='P0002','not the set of this student');
 for(const bad of [{set_id:'x'},{answers:[]},{started_at:'yesterdayish'},{started_at:null},{finished_at:'2020-01-01T00:00:00Z'}])await assert.rejects(upload(studentA,bad),e=>e.code==='22023',JSON.stringify(bad));
 const done=(await upload(studentA,{otp:` ${round.submit_otp} `})).set,by=Object.fromEntries(done.questions.map(q=>[q.id,q]));
 assert.deepEqual(wanted.map(id=>by[id].correct),[true,false,true,null,false]);assert.deepEqual(wanted.map(id=>by[id].answered),[true,true,true,true,false]);
 assert.equal(by[tf].right_answer,true);assert.match(by[tf].explanation,/customer/);assert.equal(by[code].right_answer,null);
 const again=(await upload(studentA,{otp:'',answers:{[mcq]:0}})).set;assert.deepEqual({...again,server_now:0},{...done,server_now:0},'sending again changes nothing');
 const teacherResults=async()=>{await db.exec('set role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[teacher]);try{return await one('select public.studio_question_results($1)',[round.id]);}finally{await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");}};
 const [row]=await teacherResults();
 assert.equal(row.late_minutes,150);assert.equal(row.right,2);assert.equal(Date.parse(row.started_at),start);assert.ok(Date.parse(row.uploaded_at)>Date.parse(row.finished_at));assert.equal(row.questions[0].right_answer,right);
 await db.exec('set role authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[otherTeacher]);
 try{await assert.rejects(db.query('select public.studio_question_results($1)',[round.id]),/Round not found/);}finally{await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");}
 await one(`select ${P}.release_studio_section($1,'8','A')`,[school]);assert.equal((await teacherResults()).length,1,'results stay after the section is freed');
 const b=(await take(studentB,[await idOf('profit-3')])).set;await staff(teacher,'release',{id:round.id,student:studentB});
 assert.deepEqual(await upload(studentB,{set_id:b.id,answers:{}}),{problem:'released'});
});

// Every answer again, calculated from the text that the student reads. Nothing of the script that made them is used.
test('the answers of all questions are right, and no two questions are the same',()=>{
 const read=text=>[...text.replace(/(\d),(?=\d)/g,'$1').matchAll(/\d+(?:\.\d+)?/g)].map(m=>Number(m[0]));
 const reduce=(a,b)=>{for(let i=Math.min(a,b);i>1;i--)if(a%i===0&&b%i===0)return [a/i,b/i];return [a,b];},ratio=r=>r.join(' : ');
 const want={
  'ratio-1':([a,b])=>ratio(reduce(a,b)),'ratio-2':([a])=>[2*a,3*a],'ratio-3':([a,b,c,d])=>a/b===c/d||Math.abs(a/b-c/d)<1e-12,'ratio-4':([n,cost,,m])=>[cost/n,m*cost/n],
  'compound-1':([a,b,c,d])=>`${a*c} : ${b*d}`,'compound-2':([a,b,c,d])=>[a*c,b*d,...reduce(a*c,b*d)],'compound-3':([a,b,c,d])=>Math.abs(a/b*(c/d)-1)<1e-12,'compound-4':([a,b,d,m,n])=>m/n*b*d/a,
  'percent-1':([a,b,c,d,e,g])=>[a/b*100,c/d*100,e/g*100],'percent-2':([p,n])=>p/100*n,'percent-3':([a,b,p])=>Math.abs(a/b-p/100)<1e-12,
  'percent-4':([n],t)=>{const [total,p,bus,cycle]=read(t.replace(/<[^>]*>|\[blank\d\]/g,' '));assert.equal(total,n);assert.equal(total*p/100+bus+cycle,n);return [total*p/100,bus/n*100,cycle/n*100];},
  'change-1':([a,b])=>(b/a-1)*100,'change-2':([n,p])=>[n*p/100,n*(1+p/100)],'change-3':([u,d])=>Math.abs((1+u/100)*(1-d/100)-1)<1e-12,'change-5':([p,now])=>[now/(1-p/100),now/(1-p/100)-now],
  'profit-1':([c,s])=>[s-c,(s/c-1)*100],'profit-2':([c,s])=>(1-s/c)*100,'profit-3':()=>false,'profit-4':([s,p])=>s/(1+p/100),
  'discount-1':([m,p])=>[m*p/100,m*(1-p/100)],'discount-2':([m,s])=>(1-s/m)*100,'discount-3':([a,b,c])=>Math.abs((1-a/100)*(1-b/100)-(1-c/100))<1e-12,'discount-5':([p,pay])=>[pay/(1-p/100),pay/(1-p/100)-pay],
  'tax-1':([n,p])=>[n*p/100,n*(1+p/100)],'tax-2':([t,p])=>t/(1+p/100),'tax-3':()=>true,'tax-4':([m,d,g])=>{const net=m*(1-d/100);return [net,net*g/100,net*(1+g/100)];}};
 const near=(text,value,at)=>assert.ok(Math.abs(read(text)[0]-value)<1e-6,`${at}: ${text} is not ${value}`);let calculated=0;
 for(const q of samples){
  const key=q.family.replace('c8m5-','');
  if(q.type==='code'){assert.ok(!('answer' in q),key);continue;}
  const value=want[key](read(q.question),q.template);calculated++;
  if(q.type==='mcq'){const right=q.options[q.answer];
   if(typeof value==='string')assert.equal(right,value,q.ref);else near(right,value,q.ref);
   assert.equal(new Set(q.options).size,4);assert.equal(q.options.filter(o=>typeof value==='string'?o===value:Math.abs(read(o)[0]-value)<1e-6).length,1,`${q.ref}: one right option`);
  }else if(q.type==='tf')assert.equal(q.answer,value,q.ref);
  else{assert.equal(q.answer.length,value.length);q.answer.forEach((accepted,i)=>near(accepted[0],value[i],`${q.ref} gap ${i+1}`));}
 }
 assert.ok(calculated>200);
 const text=q=>JSON.stringify([q.title.replace(/\s/g,''),q.question,q.template,q.options]);
 assert.equal(new Set(samples.map(text)).size,samples.length);assert.equal(new Set(samples.map(q=>q.title)).size,samples.length);assert.equal(new Set(samples.map(q=>q.ref)).size,samples.length);
 const size={};samples.forEach(q=>{size[q.family]=(size[q.family]||0)+1;});assert.equal(Object.values(size).filter(n=>n===8).length,30);
 assert.equal(new Set(samples.map(q=>q.topic)).size,7);assert.equal(new Set(samples.map(q=>q.type)).size,4);assert.equal(new Set(samples.map(q=>q.difficulty)).size,3);
});

test('40 students of one section take 5 each: 200 different questions, and another section starts with all of them',async()=>{
 await db.exec(`delete from public.student_section_enrollments`);
 const student=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
 for(let n=1;n<=41;n++){
  await db.query('insert into public.students(id,school_id,admission_number,name,phone,phone_e164) values($1,$2,$3,$4,$5,$5)',[student(n),school,`T${n}`,`Made-up ${n}`,phone]);
  await enroll(student(n),'8',n>40?'B':'A');
 }
 const all=[];
 for(let n=1;n<=40;n++){const r=await take(student(n),families((await list(student(n))).questions,5));assert.equal(r.set.questions.length,5,`student ${n}`);all.push(...ids(r.set));}
 assert.equal(all.length,200);assert.equal(new Set(all).size,200);assert.equal((await list(student(41))).questions.length,samples.length);
});
