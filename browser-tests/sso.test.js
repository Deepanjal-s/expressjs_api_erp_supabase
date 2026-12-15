import {test} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {chromium} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {fixture,phone,document} from '../test/fixtures.js';
const listen=app=>new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});
const origin=server=>`http://localhost:${server.address().port}`;
const stop=server=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
test('Chrome restores a real Ledger-backed session across three origins and logout revokes it everywhere',async()=>{
 const servers=[];let browser,f;
 try{
  for(let i=0;i<3;i++){const app=express();app.get('/',(_req,res)=>res.send('<!doctype html><title>Synthetic student app</title>'));app.get('/client.js',(_req,res)=>res.sendFile(fileURLToPath(new URL('../client/student-sso.js',import.meta.url))));servers.push(await listen(app));}
  f=await fixture({NODE_ENV:'development',SSO_PUBLIC_URL:'http://localhost:3001',ALLOWED_ORIGINS:servers.map(origin).join(','),TRUST_PROXY_HOPS:'0'});
  const api=await listen(f.app);servers.push(api);browser=await chromium.launch({channel:'chrome',headless:true});const context=await browser.newContext(),pages=[];
  for(const [i,appId] of ['slidestudio','htmlstudio','sheetstudio'].entries()){
   const page=await context.newPage();await page.goto(origin(servers[i]));await page.evaluate(async({baseUrl,appId})=>{const{createStudentSso}=await import('/client.js');window.sso=createStudentSso({baseUrl,appId});},{baseUrl:origin(api),appId});pages.push(page);
  }
  const signed=await pages[0].evaluate(phone=>window.sso.login('00123',phone),phone);assert.deepEqual(signed.student,{name:'Synthetic A'});
  for(const page of pages.slice(1))assert.equal((await page.evaluate(()=>window.sso.restore())).accountKey,signed.accountKey);
  const cookies=await context.cookies(origin(api));assert.equal(cookies.length,1);assert.equal(cookies[0].httpOnly,true);assert.equal(await pages[0].evaluate(()=>document.cookie.includes('technikh-student')),false);
  const id='33333333-3333-4333-8333-333333333333';await pages[0].evaluate(({id,document})=>window.sso.action('save',{id,document}),{id,document});assert.equal((await pages[0].evaluate(()=>window.sso.action('list'))).length,1);
  await pages[1].evaluate(()=>window.sso.logout());
  for(const page of [pages[0],pages[2]])assert.equal(await page.evaluate(async()=>{try{await window.sso.restore();return 200;}catch(error){return error.status;}}),401);
 }finally{if(browser)await browser.close();await Promise.all(servers.map(stop));if(f)await f.close();}
});
