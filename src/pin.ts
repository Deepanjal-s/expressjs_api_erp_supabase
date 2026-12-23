import type {Config,PinResolver,SchoolRegistry,SchoolRuntime} from './types.js';
import {digest} from './crypto.js';
import {ApiError} from './errors.js';
const REJECTED='That school PIN did not work. Check it with your teacher.';
const MINUTE=60000,HOUR=60*MINUTE;
// Like DNS: the PIN service is the nameserver, and its answers are kept here until they expire.
const FOUND_MS=12*HOUR,REJECTED_MS=5*MINUTE;
// If the service fails when an answer expires, the old answer is used for one more day, asking again every 5 minutes.
const STALE_MS=24*HOUR,STALE_RETRY_MS=5*MINUTE;
const CACHE_MAX=1000;
export function validatePin(value:unknown):string{
  if(typeof value!=='string'||!value.trim())throw new ApiError(400,'PIN_REQUIRED','Enter your school PIN.');
  const pin=value.trim();
  if(pin.length>64||!/^[\x21-\x7e]+$/.test(pin))throw new ApiError(400,'SCHOOL_PIN_REJECTED',REJECTED);
  return pin;
}
// The PIN service (the same one the Ledger uses) maps a PIN to a public project address.
// The PIN only *chooses* among schools already configured on this server; it never supplies credentials.
export function createPinResolver({config,registry,fetcher=fetch,now=Date.now}:{config:Config;registry:SchoolRegistry;fetcher?:typeof fetch;now?:()=>number}):PinResolver{
  // Keys are hashes: a PIN itself is never kept. Wrong PINs have their own map, so guesses cannot push out real schools.
  const found=new Map<string,{key:string;expires:number;staleUntil:number}>(),rejected=new Map<string,number>();
  const pending=new Map<string,Promise<SchoolRuntime>>();
  const room=(map:Map<string,unknown>)=>{if(map.size>=CACHE_MAX)map.delete(map.keys().next().value!);};
  const refuse=()=>new ApiError(400,'SCHOOL_PIN_REJECTED',REJECTED);
  // Asks the service once. null: it answered, and this PIN opens no school served here.
  async function ask(pin:string):Promise<SchoolRuntime|null>{
    let response:Response;
    try{response=await fetcher(config.pinServiceUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uuid:'',pin}),signal:AbortSignal.timeout(45000)});}
    catch{throw new ApiError(503,'PIN_SERVICE_UNAVAILABLE','The school PIN service is not reachable. Try again in a minute.');}
    let body:{success?:unknown;config?:Record<string,unknown>}|null=null;
    try{body=await response.json();}catch{/* Not an answer from the service: handled below. */}
    // A server error, a rate limit or a page that is not JSON says nothing about the PIN, so it is never "wrong PIN".
    if(response.status>=500||response.status===429||response.status===408||!body||typeof body!=='object')throw new ApiError(503,'PIN_SERVICE_UNAVAILABLE','The school PIN service is not working right now. Your PIN may be correct. Try again in a minute.');
    const raw=body.success===true&&body.config&&typeof body.config==='object'?['url','projectUrl','supabaseUrl','project_url'].map(field=>body!.config![field]).find(value=>typeof value==='string'&&value.trim()):null;
    let project:string|null=null;
    try{if(typeof raw==='string'){const url=new URL(raw.trim().replace(/\/+$/,'').replace(/\/(rest|auth)\/v1$/,''));if(url.protocol==='https:'&&url.pathname==='/'&&!url.username&&!url.password)project=url.origin;}}catch{/* Rejected below. */}
    return project?registry.byProject(project):null;
  }
  async function lookup(pin:string,id:string):Promise<SchoolRuntime>{
    let runtime:SchoolRuntime|null;
    try{runtime=await ask(pin);}
    catch(error){
      const old=found.get(id),school=old&&old.staleUntil>now()?registry.byKey(old.key):null;
      if(!old||!school)throw error;
      old.expires=Math.min(now()+STALE_RETRY_MS,old.staleUntil);return school;
    }
    found.delete(id);rejected.delete(id);
    // Unknown PIN and "valid PIN for a school this server does not serve" look the same to the browser.
    if(!runtime){room(rejected);rejected.set(id,now()+REJECTED_MS);throw refuse();}
    room(found);found.set(id,{key:runtime.school.key,expires:now()+FOUND_MS,staleUntil:now()+FOUND_MS+STALE_MS});
    return runtime;
  }
  return {
    async resolve(pin:string,beforeAsking:()=>Promise<void>=async()=>{}):Promise<SchoolRuntime>{
      const id=digest(pin);
      for(;;){
        const hit=found.get(id),school=hit&&hit.expires>now()?registry.byKey(hit.key):null;if(school)return school;
        if((rejected.get(id)||0)>now())throw refuse();
        const running=pending.get(id);
        if(!running){
          const started=(async()=>{await beforeAsking();return lookup(pin,id);})();
          pending.set(id,started);
          try{return await started;}finally{pending.delete(id);}
        }
        // Someone else is already asking about this PIN: share the answer. If their network was over its limit,
        // that says nothing about this caller, who takes a turn instead.
        try{return await running;}catch(error){if(!(error instanceof ApiError&&error.status===429))throw error;}
      }
    },
  };
}
