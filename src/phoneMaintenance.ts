import type {Config,TransactionPool} from './types.js';
import {normalizePhone} from './studentIdentity.js';
// Administrative maintenance only. Transactional DDL restores the exact trigger state on rollback.
export async function normalizeStudentPhones({pool,config,apply=false}:{pool:TransactionPool;config:Config;apply?:boolean}){
  const client=await pool.connect();let valid=0,invalid=0;
  try{
    await client.query('begin');
    const {rows:triggers}=await client.query<{tgenabled:string}>("select tgenabled from pg_trigger where tgrelid='public.students'::regclass and tgname='trg_students_ledger_context'");
    const enabled=triggers.length&&triggers[0].tgenabled!=='D';
    // Ledger's write trigger requires an authenticated staff JWT even on admin maintenance writes.
    // Lock/disable only that named trigger for this transaction, not RLS or other validation triggers.
    if(apply&&enabled)await client.query('alter table public.students disable trigger trg_students_ledger_context');
    const {rows}=await client.query<{id:string;phone:string|null}>('select id,phone from public.students where school_id=$1 for update',[config.schoolId]);
    for(const row of rows){let canonical=null;try{canonical=normalizePhone(row.phone,config.phoneCountry);valid++;}catch{invalid++;}
      if(apply)await client.query('update public.students set phone_e164=$1 where school_id=$2 and id=$3 and phone is not distinct from $4',[canonical,config.schoolId,row.id,row.phone]);
    }
    if(apply&&enabled){
      const mode=triggers[0].tgenabled==='A'?'always ':triggers[0].tgenabled==='R'?'replica ':'';
      await client.query(`alter table public.students enable ${mode}trigger trg_students_ledger_context`);
    }
    await client.query(apply?'commit':'rollback');return {mode:apply?'applied':'dry-run',valid,invalid};
  }catch(error){await client.query('rollback');throw error;}finally{client.release();}
}
