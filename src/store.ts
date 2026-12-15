import type {Config,QueryExecutor,SessionStore,SessionRecord} from './types.js';
import pg from 'pg';
export function createPool(config:Config,databaseUrl=config.databaseUrl){return new pg.Pool({connectionString:databaseUrl,ssl:config.databaseSsl?{rejectUnauthorized:true}:false,max:5,connectionTimeoutMillis:10000,statement_timeout:10000});}
export function createStore(pool:QueryExecutor):SessionStore{return {
  async get(hash:string){const {rows}=await pool.query<SessionRecord>('select encrypted_data, expires_at from student_sso_private.sessions where token_hash=$1 and expires_at>now()',[hash]);return rows[0]||null;},
  async put(hash:string,data:string,expiresAt:number){await pool.query('insert into student_sso_private.sessions(token_hash,encrypted_data,expires_at) values ($1,$2,$3)',[hash,data,new Date(expiresAt)]);},
  async remove(hash:string){await pool.query('delete from student_sso_private.sessions where token_hash=$1',[hash]);},
  async limit(hash:string,max:number,windowMs:number){
    const {rows}=await pool.query<{attempts:number}>(`insert into student_sso_private.rate_limits as limits(bucket_hash,attempts,expires_at)
      values ($1,1,now()+$2 * interval '1 millisecond')
      on conflict(bucket_hash) do update set
        attempts=case when limits.expires_at<=now() then 1 else limits.attempts+1 end,
        expires_at=case when limits.expires_at<=now() then excluded.expires_at else limits.expires_at end
      returning attempts`,[hash,windowMs]);
    return rows[0].attempts<=max;
  },
  async cleanup(){await pool.query('delete from student_sso_private.sessions where expires_at<=now()');await pool.query('delete from student_sso_private.rate_limits where expires_at<=now()');},
};}
