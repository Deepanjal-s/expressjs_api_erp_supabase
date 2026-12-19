import {readConfig} from './config.js';
import {createPool} from './store.js';
import {normalizeStudentPhones} from './phoneMaintenance.js';
// Admin tool: one school per run, from the .env single-school settings.
const config=readConfig({...process.env,SCHOOLS_FILE:''}),pool=createPool(config);
try{console.log(JSON.stringify(await normalizeStudentPhones({pool,config,apply:process.argv.includes('--apply')})));}
catch(error){
  // Never print the connection URL or student data; the error code is enough to say what to fix.
  const code=(error as {code?:string})?.code;
  console.error('Phone normalization rolled back. '+(code==='42501'
    ?'DATABASE_URL has no permission to update students: it is probably the restricted runtime URL. Run this with the administrative DATABASE_URL, then switch .env back.'
    :'Check the administrative connection and school settings.'));
  process.exitCode=1;}
finally{await pool.end();}
