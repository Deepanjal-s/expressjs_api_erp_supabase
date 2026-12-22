import {test} from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {fixture,env,school,otherSchool,studentA,studentB,phone,document} from './fixtures.js';
import {readConfig} from '../dist/config.js';
import {normalizePhone,validateAdmission,MISMATCH} from '../dist/studentIdentity.js';
import {unseal} from '../dist/crypto.js';
const origin='https://slidestudio.technikh.com',other='https://sheetstudio.technikh.com';
const req=(f,method,path,from=origin)=>request(f.app)[method](path).set('Origin',from).set('X-Forwarded-Proto','https');
const login=f=>req(f,'post','/api/auth/login').send({admission:'00123',phone});
const cookie=response=>response.headers['set-cookie'][0].split(';')[0];
const auth=(f,path,signed,body)=>req(f,'post',path).set('Cookie',cookie(signed)).set('X-CSRF-Token',signed.body.csrfToken).send(body);

test('strict canonical phones and admission text preserve leading zeroes, reject ambiguity and last-digit collisions',()=>{
 assert.equal(normalizePhone('(207) 946-0018','US'),phone);assert.equal(normalizePhone('+44 20 7946 0018','US'),'+442079460018');
 assert.notEqual(normalizePhone('+44 20 7946 0018','US'),phone);
 for(const value of ['2025550123,2025550124','+12079460018 ext 2','202/555/0123','hello 2025550123','123',null])assert.throws(()=>normalizePhone(value,'US'));
 assert.equal(validateAdmission(' 00123 '),'00123');for(const value of ['a\n','\u0000x',123,''])assert.throws(()=>validateAdmission(value));
});
test('verify-only checks authoritative school/active records, returns only name and sets no cookie',async()=>{
 const f=await fixture();try{
  const verify=(admissionNumber='00123',phoneNumber=phone)=>req(f,'post','/api/students/verify').send({admissionNumber,phoneNumber});
  const ok=await verify();assert.deepEqual(ok.body,{success:true,verificationMethod:'record_match',student:{name:'Synthetic A'}});assert.equal(ok.headers['set-cookie'],undefined);
  for(const [a,p] of [['123',phone],['00123','+442079460018'],['unknown',phone]])assert.deepEqual((await verify(a,p)).body,{success:false,message:MISMATCH});
  await f.db.query("update public.students set status='inactive' where id=$1",[studentA]);assert.equal((await verify()).body.success,false);
  await f.db.query("update public.students set status='active',phone_e164=null where id=$1",[studentA]);assert.equal((await verify()).body.success,false);
  assert.equal(await f.identity.current(studentA),null);
 }finally{await f.close();}
});
test('one encrypted phone-free session restores across app origins, has secure host-only cookie, and logout revokes it',async()=>{
 const f=await fixture();try{
  const signed=await login(f);assert.equal(signed.status,200);const c=cookie(signed);
  assert.match(c,/^__Host-technikh-student=/);for(const flag of ['Secure','HttpOnly','SameSite=Lax','Path=/'])assert.ok(signed.headers['set-cookie'][0].includes(flag));assert.doesNotMatch(signed.headers['set-cookie'][0],/Domain=/i);
  assert.deepEqual(signed.body.student,{name:'Synthetic A'});assert.ok(signed.body.accountKey);assert.equal(JSON.stringify(signed.body).includes(studentA),false);
  const {rows}=await f.db.query('select encrypted_data from student_sso_private.sessions');const payload=unseal(rows[0].encrypted_data,f.config.encryptionKey);assert.equal(payload.studentId,studentA);assert.equal(payload.phone,undefined);assert.equal(payload.admission,undefined);
  for(const from of [other,'https://htmlstudio.technikh.com']){const restored=await req(f,'get','/api/auth/session',from).set('Cookie',c);assert.equal(restored.status,200);assert.equal(restored.body.accountKey,signed.body.accountKey);assert.equal(restored.headers['access-control-allow-origin'],from);}
  assert.equal((await auth(f,'/api/auth/logout',signed,{})).status,204);assert.equal((await req(f,'get','/api/auth/session').set('Cookie',c)).status,401);
 }finally{await f.close();}
});
test('phone/admission/status changes and expired/corrupt sessions invalidate sign-in',async()=>{
 const f=await fixture();try{
  for(const sql of ["update public.students set phone_e164='+12025550124' where admission_number='00123'","update public.students set admission_number='changed' where admission_number='00123'","update public.students set status='inactive' where admission_number='00123'"]){
   await f.db.query("update public.students set admission_number='00123',phone_e164=$1,status='active' where id=$2",[phone,studentA]);const signed=await login(f);await f.db.exec(sql);assert.equal((await req(f,'get','/api/auth/session').set('Cookie',cookie(signed))).status,401);
  }
  await f.db.query("update public.students set status='active',phone_e164=$1 where id=$2",[phone,studentA]);let signed=await login(f);await f.db.exec("update student_sso_private.sessions set encrypted_data='broken'");assert.equal((await req(f,'get','/api/auth/session').set('Cookie',cookie(signed))).status,401);
  signed=await login(f);await f.db.exec("update student_sso_private.sessions set expires_at=now()-interval '1 second'");assert.equal((await req(f,'get','/api/auth/session').set('Cookie',cookie(signed))).status,401);
 }finally{await f.close();}
});
test('origin, HTTPS, CSRF and shared login/verify throttles block bypasses',async()=>{
 const f=await fixture();try{
  assert.equal((await req(f,'get','/api/auth/session','https://evil.technikh.com')).status,403);
  assert.equal((await request(f.app).get('/api/auth/session')).status,403);
  assert.equal((await req(f,'post','/api/auth/login').set('X-Forwarded-Proto','http').send({})).status,400);
  assert.equal((await req(f,'post','/api/auth/login').type('form').send({})).status,415);
  const signed=await login(f);assert.equal((await req(f,'post','/api/auth/logout').set('Cookie',cookie(signed)).send({})).status,403);
  assert.equal((await req(f,'options','/api/auth/login')).status,204);
  let result;for(let i=0;i<11;i++){result=await req(f,'post',i%2?'/api/auth/login':'/api/students/verify').send(i%2?{admission:'wrong',phone}:{admissionNumber:'wrong',phoneNumber:phone});}assert.equal(result.status,429);
 }finally{await f.close();}
});
test('real PostgreSQL functions enforce UUID ownership, conflicts, sharing, school scope and least privilege',async()=>{
 const f=await fixture();try{
  const s={schoolId:school,studentId:studentA},b={schoolId:school,studentId:studentB},id='33333333-3333-4333-8333-333333333333';
  await f.db.exec('set role technikh_sso_runtime');
  assert.equal((await f.identity.verify('00123',phone)).id,studentA);
  assert.equal((await f.identity.verify('00124',phone)).id,studentB);assert.equal(await f.identity.verify('00123','+442079460018'),null);
  for(const sql of ['select * from public.students','select * from public.slide_studio_presentations','select public.choice_student_identity(\'x\',\'x\')'])await assert.rejects(()=>f.db.query(sql),{code:'42501'});
  const saved=await f.cloud.action('slidestudio',s,'save',{id,document});assert.equal(saved.version,1);assert.equal((await f.cloud.action('slidestudio',s,'list',{})).length,1);assert.deepEqual(await f.cloud.action('slidestudio',b,'list',{}),[]);
  await assert.rejects(()=>f.cloud.action('slidestudio',b,'load',{id}),{code:'P0002'});
  await assert.rejects(()=>f.cloud.action('slidestudio',b,'save',{id,expected_version:1,document}),{code:'40001'});
  await assert.rejects(()=>f.cloud.action('slidestudio',s,'save',{id,document}),{code:'40001'});
  assert.equal((await f.cloud.action('slidestudio',s,'save',{id,expected_version:1,document})).version,2);
  await assert.rejects(()=>f.cloud.action('slidestudio',{...s,schoolId:otherSchool},'list',{}),{code:'42501'});
  await assert.rejects(()=>f.cloud.share(b,'share',id),{code:'P0002'});const shared=await f.cloud.share(s,'share',id);
  assert.equal((await f.cloud.readShared(id,shared.share_token)).document.presentation.slides[0].notes,undefined);
  assert.equal((await f.cloud.action('slidestudio',s,'load',{id})).document.presentation.slides[0].notes,'Private reminder');
  await f.cloud.share(s,'unshare',id);await assert.rejects(()=>f.cloud.readShared(id,shared.share_token),{code:'P0002'});
  await f.db.exec('reset role;set role anon');for(const sql of ["select * from student_sso_private.lookup_login_student(null,'00123')",'select * from public.students'])await assert.rejects(()=>f.db.query(sql),{code:'42501'});
 }finally{await f.close();}
});
test('API ignores forged owner arguments, rotates sessions and safely maps SQL conflicts',async()=>{
 const f=await fixture();try{
  const signed=await login(f),id='33333333-3333-4333-8333-333333333333';
  const saved=await auth(f,'/api/apps/slidestudio/action',signed,{action:'save',schoolId:otherSchool,studentId:studentB,payload:{id,document}});assert.equal(saved.status,200);
  const owner=(await f.db.query('select student_id from public.slide_studio_presentations')).rows[0];assert.equal(owner.student_id,studentA);
  assert.equal((await auth(f,'/api/apps/slidestudio/action',signed,{action:'save',payload:{id,document}})).status,409);
  assert.equal((await auth(f,'/api/apps/htmlstudio/action',signed,{action:'list'})).status,503);
  const second=await req(f,'post','/api/auth/login').set('Cookie',cookie(signed)).send({admission:'00123',phone});assert.equal(second.status,200);assert.equal((await req(f,'get','/api/auth/session').set('Cookie',cookie(signed))).status,401);
 }finally{await f.close();}
});
test('raw phone edits clear canonical value and configuration fails closed',async()=>{
 const f=await fixture();try{await f.db.query('update public.students set phone=$1 where id=$2',['+12025550124',studentA]);assert.equal((await f.db.query('select phone_e164 from public.students where id=$1',[studentA])).rows[0].phone_e164,null);
 for(const patch of [{SSO_PUBLIC_URL:'https://api.onrender.com'},{SCHOOL_ID:'bad'},{PHONE_DEFAULT_COUNTRY:'XX'},{ALLOWED_ORIGINS:'https://*.technikh.com'},{SESSION_ENCRYPTION_KEY:'weak'},{DATABASE_SSL:'false'}])assert.throws(()=>readConfig({...env,...patch}));
 // Production allows only exact HTTPS *.technikh.com origins: no GitHub Pages, no lookalikes, no http, no localhost.
 for(const origin of ['https://pragament.github.io','https://evil-technikh.com','https://technikh.com.evil.com','https://levelup.technikh.com.evil.com','https://technikh.com','http://levelup.technikh.com','https://levelup.technikh.com/path','http://localhost:5173'])assert.throws(()=>readConfig({...env,ALLOWED_ORIGINS:origin}),/ALLOWED_ORIGINS/,origin);
 assert.deepEqual(readConfig({...env,ALLOWED_ORIGINS:'https://levelup.technikh.com'}).origins,['https://levelup.technikh.com']);
 assert.ok(readConfig(env).origins.every(o=>o.startsWith('https://')&&o.endsWith('.technikh.com')));
 // localhost stays allowed outside production, for development.
 assert.deepEqual(readConfig({...env,NODE_ENV:'development',ALLOWED_ORIGINS:'http://localhost:5173'}).origins,['http://localhost:5173']);
 }finally{await f.close();}
});
test('phone maintenance respects dry-run and restores Ledger authentication trigger after an atomic admin update',async()=>{
 const {normalizeStudentPhones}=await import('../dist/phoneMaintenance.js');const f=await fixture();try{
  await f.db.exec(`create function public.test_ledger_guard() returns trigger language plpgsql as $$begin raise exception 'LEDGER_AUTH_REQUIRED';end$$;
  create trigger trg_students_ledger_context before update on public.students for each row execute function public.test_ledger_guard();`);
  const pool={connect:async()=>({query:f.db.query.bind(f.db),release(){}})};
  await assert.rejects(()=>f.db.query('update public.students set phone_e164=null'),/LEDGER_AUTH_REQUIRED/);
  assert.equal((await normalizeStudentPhones({pool,config:f.config})).mode,'dry-run');
  assert.deepEqual(await normalizeStudentPhones({pool,config:f.config,apply:true}),{mode:'applied',valid:2,invalid:0});
  assert.equal((await f.db.query("select tgenabled from pg_trigger where tgname='trg_students_ledger_context'")).rows[0].tgenabled,'O');
  await assert.rejects(()=>f.db.query('update public.students set phone_e164=null'),/LEDGER_AUTH_REQUIRED/);
 }finally{await f.close();}
});
test('late unauthorized restore cannot clear a newer client login',async()=>{
 const {createStudentSso}=await import('../client/student-sso.js');let release;
 const stale=new Promise(resolve=>{release=resolve;});
 const current={student:{name:'New'},accountKey:'new',csrfToken:'new-csrf',expiresAt:Date.now()+60000};
 const client=createStudentSso({appId:'slidestudio',fetcher:async url=>String(url).endsWith('/session')?stale:Response.json(current)});
 const pending=client.restore().catch(error=>error);await client.login('00123',phone);release(Response.json({error:{code:'SIGN_IN_REQUIRED',message:'Expired'}},{status:401}));await pending;
 assert.equal(client.getSession().accountKey,'new');
});
test('Render startup HTML gives a recoverable error without retrying a cloud write',async()=>{
 const {createStudentSso}=await import('../client/student-sso.js');let writes=0;
 const client=createStudentSso({appId:'slidestudio',fetcher:async url=>{
   if(String(url).endsWith('/session'))return Response.json({student:{name:'Synthetic'},accountKey:'account',csrfToken:'csrf',expiresAt:Date.now()+60000});
   writes++;return new Response('<html>Starting</html>',{status:503,headers:{'Content-Type':'text/html'}});
 }});
 await assert.rejects(()=>client.action('save',{}),error=>error.status===503&&error.code==='SERVICE_UNAVAILABLE'&&error.message.includes('starting'));
 assert.equal(writes,1);
});
