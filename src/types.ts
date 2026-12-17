import type {CountryCode} from 'libphonenumber-js';
// One school = one Supabase project + its school UUID + a private runtime database connection.
export interface School {key:string;name:string;project:string;schoolId:string;phoneCountry:CountryCode;databaseUrl:string;}
export interface Config {
  production:boolean;publicUrl:string;origins:string[];project:string;schoolId:string;
  phoneCountry:CountryCode;encryptionKey:Buffer;sessionMs:number;trustProxy:number;port:number;
  databaseUrl:string;databaseSsl:boolean;apps:Record<string,string>;
  // multiSchool: schools come from SCHOOLS_FILE and login needs a school PIN. Otherwise schools has the single .env school.
  multiSchool:boolean;schools:School[];sessionDatabaseUrl:string;pinServiceUrl:string;
}
export interface StudentRow extends Record<string,unknown> {id:string;admission_number:string;name:string;phone_e164:string|null;}
export interface StudentSession {format:2;project:string;schoolId:string;studentId:string;fingerprint:string;csrf:string;expiresAt:number;}
export interface SessionRecord extends Record<string,unknown> {encrypted_data:string;expires_at:Date|string|number;}
export interface QueryExecutor {
  query<T extends Record<string,unknown> = Record<string,unknown>>(text:string,values?:unknown[]):Promise<{rows:T[]}>;
}
export interface TransactionClient extends QueryExecutor {release():void;}
export interface TransactionPool extends QueryExecutor {connect():Promise<TransactionClient>;}
export interface SessionStore {
  get(hash:string):Promise<SessionRecord|null>;put(hash:string,data:string,expiresAt:number):Promise<void>;
  remove(hash:string):Promise<void>;limit(hash:string,max:number,windowMs:number):Promise<boolean>;cleanup():Promise<void>;
}
export interface Identity {
  fingerprint(row:StudentRow):string;accountKey(row:StudentRow):string;
  verify(admission:unknown,phone:unknown):Promise<StudentRow|null>;current(id:string):Promise<StudentRow|null>;
}
export interface SchoolRuntime {school:School;identity:Identity;cloud:Cloud;}
export interface SchoolRegistry {
  all():SchoolRuntime[];byProject(project:string):SchoolRuntime|null;
  bySession(session:{project:string;schoolId:string}):SchoolRuntime|null;byKey(key:unknown):SchoolRuntime|null;
}
export interface PinResolver {resolve(pin:string):Promise<SchoolRuntime>;isCached(pin:string):boolean;}
export interface Cloud {
  action(app:string,session:StudentSession,action:string,payload:Record<string,unknown>):Promise<unknown>;
  share(session:StudentSession,action:string,id:string):Promise<unknown>;
  readShared(id:string,token:string):Promise<unknown>;
}
declare global {
  namespace Express {
    interface Request {sessionHash?:string|null;studentSession:StudentSession;student:StudentRow;school:SchoolRuntime;}
  }
}
