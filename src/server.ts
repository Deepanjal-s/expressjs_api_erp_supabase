import {readConfig} from './config.js';
import {createPool,createStore} from './store.js';
import {createIdentity} from './studentIdentity.js';
import {createCloud} from './cloud.js';
import {createApp} from './app.js';
async function start(){
  const config=readConfig(),pool=createPool(config),store=createStore(pool);
  pool.on('error',()=>console.error('Session database connection failed.'));
  await pool.query('select token_hash from student_sso_private.sessions limit 0');
  await pool.query('select * from student_sso_private.lookup_login_student($1::uuid,$2::text)',[config.schoolId,'']);
  await store.cleanup();
  const cleanup=setInterval(()=>store.cleanup().catch(()=>console.error('Session cleanup failed.')),15*60000);cleanup.unref();
  const server=createApp({config,store,identity:createIdentity({pool,config}),cloud:createCloud({pool,config})}).listen(config.port,()=>console.log(`Student SSO listening on port ${config.port}`));
  server.on('error',()=>{console.error('Student SSO could not listen on its configured port.');process.exit(1);});
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{clearInterval(cleanup);server.close(async()=>{await pool.end();process.exit(0);});setTimeout(()=>process.exit(1),10000).unref();});
}
start().catch(()=>{console.error('Student SSO failed to start. Check environment settings, database connectivity and the session migration.');process.exit(1);});
