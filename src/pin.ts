import type {Config,PinResolver,SchoolRegistry,SchoolRuntime} from './types.js';
import {digest} from './crypto.js';
import {ApiError} from './errors.js';
const REJECTED='That school PIN did not work. Check it with your teacher.';
const CACHE_MS=10*60000,CACHE_MAX=1000;
export function validatePin(value:unknown):string{
  if(typeof value!=='string'||!value.trim())throw new ApiError(400,'PIN_REQUIRED','Enter your school PIN.');
  const pin=value.trim();
  if(pin.length>64||!/^[\x21-\x7e]+$/.test(pin))throw new ApiError(400,'SCHOOL_PIN_REJECTED',REJECTED);
  return pin;
}
// The PIN service (the same one the Ledger uses) maps a PIN to a public project address.
// The PIN only *chooses* among schools already configured on this server; it never supplies credentials.
export function createPinResolver({config,registry,fetcher=fetch,now=Date.now}:{config:Config;registry:SchoolRegistry;fetcher?:typeof fetch;now?:()=>number}):PinResolver{
  const cache=new Map<string,{key:string;expires:number}>();
  const cached=(pin:string)=>{const hit=cache.get(digest(pin));if(!hit||hit.expires<=now()){if(hit)cache.delete(digest(pin));return null;}return registry.byKey(hit.key);};
  return {
    isCached:pin=>Boolean(cached(pin)),
    async resolve(pin:string):Promise<SchoolRuntime>{
      const hit=cached(pin);if(hit)return hit;
      let response:Response;
      try{response=await fetcher(config.pinServiceUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uuid:'',pin}),signal:AbortSignal.timeout(45000)});}
      catch{throw new ApiError(503,'PIN_SERVICE_UNAVAILABLE','The school PIN service is not reachable. Try again in a minute.');}
      let body:{success?:unknown;config?:Record<string,unknown>}|null=null;
      try{body=await response.json();}catch{/* Treated as a rejected PIN below. */}
      if(response.status>=500&&!body)throw new ApiError(503,'PIN_SERVICE_UNAVAILABLE','The school PIN service is starting. Try again in a minute.');
      const raw=body?.success===true&&body.config&&typeof body.config==='object'?['url','projectUrl','supabaseUrl','project_url'].map(field=>body!.config![field]).find(value=>typeof value==='string'&&value.trim()):null;
      let project:string|null=null;
      try{if(typeof raw==='string'){const url=new URL(raw.trim().replace(/\/+$/,'').replace(/\/(rest|auth)\/v1$/,''));if(url.protocol==='https:'&&url.pathname==='/'&&!url.username&&!url.password)project=url.origin;}}catch{/* Rejected below. */}
      // Unknown PIN and "valid PIN for a school this server does not serve" look the same to the browser.
      const runtime=project?registry.byProject(project):null;
      if(!runtime)throw new ApiError(400,'SCHOOL_PIN_REJECTED',REJECTED);
      if(cache.size>=CACHE_MAX)cache.delete(cache.keys().next().value!);
      cache.set(digest(pin),{key:runtime.school.key,expires:now()+CACHE_MS});
      return runtime;
    },
  };
}
