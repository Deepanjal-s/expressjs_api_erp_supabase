import type pg from 'pg';
import {readConfig} from './config.js';
import {createPool,createStore} from './store.js';
import {createSchoolRegistry} from './schools.js';
import {createPinResolver} from './pin.js';
import {createApp} from './app.js';
async function start(){
  const config=readConfig();
  // One pool per distinct database URL: the central session database, plus each school's database.
  const pools=new Map<string,pg.Pool>();
  const poolFor=(url:string)=>{let pool=pools.get(url);if(!pool){pool=createPool(config,url);pool.on('error',()=>console.error('A database connection failed.'));pools.set(url,pool);}return pool;};
  const sessionPool=poolFor(config.sessionDatabaseUrl),store=createStore(sessionPool);
  await sessionPool.query('select token_hash from student_sso_private.sessions limit 0');
  const schools=createSchoolRegistry({config,poolFor:school=>poolFor(school.databaseUrl)});
  // Single school: it must work before the server starts (unchanged behaviour).
  // Multi-school: one unreachable school must not take sign-in down for every other school.
  for(const school of config.schools){
    try{await poolFor(school.databaseUrl).query('select * from student_sso_private.lookup_login_student($1::uuid,$2::text)',[school.schoolId,'']);}
    catch(error){if(!config.multiSchool)throw error;console.error(`School "${school.name}" (${school.key}) is not ready: check its database connection and migrations.`);}
  }
  await store.cleanup();
  const cleanup=setInterval(()=>store.cleanup().catch(()=>console.error('Session cleanup failed.')),15*60000);cleanup.unref();
  const server=createApp({config,store,schools,pins:createPinResolver({config,registry:schools})}).listen(config.port,()=>console.log(`Student SSO listening on port ${config.port} for ${config.schools.length} school${config.schools.length===1?'':'s'}${config.multiSchool?' (school PIN sign-in)':''}`));
  server.on('error',()=>{console.error('Student SSO could not listen on its configured port.');process.exit(1);});
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{clearInterval(cleanup);server.close(async()=>{await Promise.all([...pools.values()].map(pool=>pool.end()));process.exit(0);});setTimeout(()=>process.exit(1),10000).unref();});
}
start().catch(()=>{console.error('Student SSO failed to start. Check environment settings, database connectivity and the session migration.');process.exit(1);});
