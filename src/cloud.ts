import type {Config,QueryExecutor,StudentSession,Cloud} from './types.js';
import {ApiError} from './errors.js';
export function createCloud({pool,config}:{pool:QueryExecutor;config:Config}):Cloud{
  return {
    async action(app:string,session:StudentSession,action:string,payload:Record<string,unknown>){
      const configured=Object.hasOwn(config.apps,app)?config.apps[app]:null;
      if(!configured)throw new ApiError(503,'APP_NOT_CONFIGURED','Cloud storage for this app is not configured.');
      const name = app === 'levelup' && ['activities','activity_template','activity_submit'].includes(action)
        ? 'studio_activity_action'
        : app === 'htmlstudio' && action === 'question_upload' ? 'studio_question_upload'
        : app === 'htmlstudio' && action.startsWith('question_') ? 'studio_question_action' : configured;
      // Identifiers come exclusively from validated server configuration, never request input.
      const {rows}=await pool.query(`select student_sso_private.${name}($1::uuid,$2::uuid,$3::text,$4::jsonb) as data`,[session.schoolId,session.studentId,action,JSON.stringify(payload)])
        // This school's database does not have the migration for these actions yet.
        .catch(error=>{throw error?.code==='42883'?new ApiError(503,'APP_NOT_CONFIGURED','Your school has not finished setting up this app. Tell your teacher.'):error;});
      return rows[0].data;
    },
    async share(session:StudentSession,action:string,id:string){
      const {rows}=await pool.query('select student_sso_private.slide_studio_share_action($1::uuid,$2::uuid,$3::text,$4::uuid) as data',[session.schoolId,session.studentId,action,id]);return rows[0].data;
    },
    async readShared(id:string,token:string){
      const {rows}=await pool.query('select student_sso_private.slide_studio_read_shared($1::uuid,$2::uuid) as data',[id,token]);return rows[0].data;
    },
    async readSharedReport(tokenHash:string){
      const {rows}=await pool.query('select student_sso_private.levelup_read_shared_report($1::text) as data',[tokenHash]);return rows[0]?.data??null;
    },
  };
}
